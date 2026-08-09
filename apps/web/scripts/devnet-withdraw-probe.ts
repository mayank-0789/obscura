import "dotenv/config";
import { createHmac } from "node:crypto";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddress } from "@solana/spl-token";
import { address } from "@solana/kit";
import {
  createSignerFromPrivateKeyBytes,
  getUmbraClient,
  getUmbraRelayer,
} from "@umbra-privacy/sdk";
import { getETAIntoSelfBurnableStealthPoolNoteCreatorFunction } from "@umbra-privacy/sdk/deposit";
import { getEncryptedBalanceQuerierFunction } from "@umbra-privacy/sdk/query";
import {
  getBurnableStealthPoolNoteScannerFunction,
  getSelfBurnableStealthPoolNoteIntoATABurnerFunction,
} from "@umbra-privacy/sdk/burn";
import {
  getETAIntoStealthPoolNoteCreatorProver,
  getClaimSelfClaimableUtxoIntoPublicBalanceProver,
} from "@umbra-privacy/sdk/zk-prover";
import { createU64 } from "@umbra-privacy/sdk/types";

/**
 * Is CASH-OUT blocked by the same upstream outage as claiming?
 *
 * Cash-out step A (lib/umbra.ts:withdrawEtaIntoOwnAtaViaNote — what
 * app/api/merchants/me/cashout actually calls) is three operations:
 *
 *   A1  ETA -> self-burnable note        (a note CREATION, same family as paying)
 *   A2  scan for that note               (indexer read)
 *   A3  burn the note -> own public ATA  (a CLAIM-family MPC computation, via relayer)
 *
 * A1 and A2 are known good — paying and scanning both work today. A3 is the question: if
 * claim computations are dead cluster-wide, cash-out dies at the last step, with the money
 * already debited out of the ETA and sitting in an unburnt note.
 *
 * Run against a subject that already holds a shared balance.
 *   PROBE_SUBJECT=agent PROBE_SUBJECT_ID=<id> npx tsx scripts/devnet-withdraw-probe.ts
 */

const RPC = process.env.HELIUS_RPC_URL!;
const INDEXER = process.env.UMBRA_INDEXER_URL!;
const RELAYER = process.env.UMBRA_RELAYER_URL!;
const MINT = process.env.STABLECOIN_MINT!;
const NETWORK = (process.env.UMBRA_NETWORK ?? "devnet") as "devnet" | "mainnet" | "localnet";
const SEED = process.env.UMBRA_AGENT_SEED_SECRET!;
const SUBJECT = (process.env.PROBE_SUBJECT ?? "agent") as "agent" | "merchant";
const SUBJECT_ID = process.env.PROBE_SUBJECT_ID!;
const AMOUNT = BigInt(process.env.WITHDRAW_MICROS ?? "5000000"); // 5 dUSDC

const conn = new Connection(RPC, "confirmed");
const mintPk = new PublicKey(MINT);
const usd = (m: bigint | null) => (m == null ? "(none)" : (Number(m) / 1e6).toFixed(6));

function derive(subject: "agent" | "merchant", id: string): Keypair {
  const mac = createHmac("sha256", SEED);
  mac.update(`umbra/v1/${subject}-signing-key|`);
  mac.update(id);
  return Keypair.fromSeed(mac.digest());
}

async function main() {
  if (!SUBJECT_ID) throw new Error("PROBE_SUBJECT_ID required");
  const kp = derive(SUBJECT, SUBJECT_ID);
  const signer = await createSignerFromPrivateKeyBytes(kp.secretKey);
  const client = await getUmbraClient({
    signer,
    network: NETWORK,
    rpcUrl: RPC,
    rpcSubscriptionsUrl:
      process.env.UMBRA_RPC_SUBSCRIPTIONS_URL ?? RPC.replace(/^https?:\/\//, "wss://"),
    indexerApiEndpoint: INDEXER,
  });

  const readEta = async () => {
    const r = await getEncryptedBalanceQuerierFunction({ client })([address(MINT)]);
    const e = r.get(address(MINT)) as { state: string; balance?: bigint } | undefined;
    return { state: e?.state ?? "(none)", balance: e?.state === "shared" ? e.balance! : null };
  };
  const readAta = async () => {
    const ata = await getAssociatedTokenAddress(mintPk, kp.publicKey, false, TOKEN_PROGRAM_ID);
    try {
      const b = await conn.getTokenAccountBalance(ata);
      return BigInt(b.value.amount);
    } catch {
      return 0n;
    }
  };

  console.log("======== CASH-OUT STEP A PROBE ========");
  console.log(`${SUBJECT} ${kp.publicKey.toBase58()}  (${SUBJECT_ID})`);
  const etaBefore = await readEta();
  const ataBefore = await readAta();
  console.log(`  ETA before      state=${etaBefore.state} balance=${usd(etaBefore.balance)}`);
  console.log(`  own ATA before  ${usd(ataBefore)}`);
  if (etaBefore.state !== "shared" || (etaBefore.balance ?? 0n) < AMOUNT) {
    throw new Error(`need a shared balance of at least ${usd(AMOUNT)}`);
  }

  // A1 — ETA -> self-burnable note. Same operation family as paying, expected to work.
  console.log(`\n  A1  ETA -> self-burnable note (${usd(AMOUNT)})`);
  const createNote = getETAIntoSelfBurnableStealthPoolNoteCreatorFunction(
    { client },
    { zkProver: getETAIntoStealthPoolNoteCreatorProver() },
  );
  let t = Date.now();
  const created = await createNote({
    amount: createU64({ value: AMOUNT }),
    destinationAddress: address(kp.publicKey.toBase58()),
    mint: address(MINT),
  });
  console.log(`      status=${created.callback?.status ?? "(none)"} (${Date.now() - t}ms)`);
  const etaAfterA1 = await readEta();
  console.log(`      ETA now: ${usd(etaAfterA1.balance)}  (debited ${usd((etaBefore.balance ?? 0n) - (etaAfterA1.balance ?? 0n))})`);

  // A2 — scan.
  console.log(`\n  A2  scan for the self note`);
  const scan = getBurnableStealthPoolNoteScannerFunction({ client });
  let notes: unknown[] = [];
  for (let i = 0; i < 12 && notes.length === 0; i++) {
    const s = await scan();
    notes = (s.etaToStealthPoolSelfBurnable ?? []).map((n) => ({ ...n, kind: "self-burnable" as const }));
    if (notes.length === 0) await new Promise((r) => setTimeout(r, 5000));
  }
  console.log(`      self-burnable notes: ${notes.length}`);

  // A3 — burn -> own ATA. THIS is the claim-family computation under test.
  console.log(`\n  A3  burn note -> own public ATA   <<< the step in question`);
  if (!client.fetchBatchMerkleProof) throw new Error("indexer unreachable");
  const relayer = getUmbraRelayer({ apiEndpoint: RELAYER });
  const burn = getSelfBurnableStealthPoolNoteIntoATABurnerFunction(
    { client },
    {
      fetchBatchMerkleProof: client.fetchBatchMerkleProof,
      zkProver: getClaimSelfClaimableUtxoIntoPublicBalanceProver(),
      relayer: {
        submitBurn: relayer.submitClaim,
        pollBurnStatus: relayer.pollClaimStatus,
        getRelayerAddress: relayer.getRelayerAddress,
      },
    },
  );
  t = Date.now();
  let outcome = "(none)";
  try {
    const res = await burn(notes as never);
    for (const b of res.batches.values()) {
      outcome = `${b.status}${b.failureReason ? ` — ${b.failureReason}` : ""}`;
    }
  } catch (e) {
    outcome = `THREW — ${(e as Error).message.slice(0, 200)}`;
  }
  console.log(`      outcome: ${outcome} (${Date.now() - t}ms)`);

  const etaAfter = await readEta();
  const ataAfter = await readAta();
  console.log(`\n  ETA after       ${usd(etaAfter.balance)}`);
  console.log(`  own ATA after   ${usd(ataAfter)}`);

  const landed = ataAfter > ataBefore;
  console.log(
    `\n  RESULT: ${landed ? "✅ CASH-OUT STEP A WORKS" : "❌ CASH-OUT BLOCKED — funds debited from the ETA but never reached the ATA"}`,
  );
  if (!landed) {
    console.log("  The money is in an unburnt self-note. It is not lost, but it is not");
    console.log("  spendable until the burn completes.");
  }
}

main().catch((e) => {
  console.error("WITHDRAW PROBE FAILED:", e);
  process.exit(1);
});
