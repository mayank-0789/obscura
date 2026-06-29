import "dotenv/config";
import { createHmac } from "node:crypto";
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction,
  getAssociatedTokenAddress,
} from "@solana/spl-token";
import { address } from "@solana/kit";
import { createSignerFromPrivateKeyBytes, getUmbraClient } from "@umbra-privacy/sdk";
import { getATAIntoETADirectDepositorFunction } from "@umbra-privacy/sdk/deposit";
import { createU64 } from "@umbra-privacy/sdk/types";

// Devnet funding helper. The treasury is registered under v4 and fails v5's
// key-consistency check, so we can't use it as the Umbra depositor. Instead:
//   1) plain SPL transfer WSOL: treasury ATA -> agent ATA (no Umbra check)
//   2) the agent (v5-registered, consistent) self-deposits ATA -> its own ETA
//   pnpm --filter web exec tsx scripts/deposit-to-agent.ts <agentId> <amount>
function deriveAgentKeypair(agentId: string): Keypair {
  const mac = createHmac("sha256", process.env.UMBRA_AGENT_SEED_SECRET!);
  mac.update("umbra/v1/agent-signing-key|");
  mac.update(agentId);
  return Keypair.fromSeed(mac.digest());
}

async function main() {
  const agentId = process.argv[2];
  const amount = BigInt(process.argv[3] ?? "50000000");
  if (!agentId) throw new Error("usage: tsx scripts/deposit-to-agent.ts <agentId> <amount>");

  const rpcUrl = process.env.HELIUS_RPC_URL!;
  const network = (process.env.UMBRA_NETWORK ?? "devnet") as "devnet" | "mainnet" | "localnet";
  const mint = process.env.STABLECOIN_MINT!;
  const indexerApiEndpoint = process.env.UMBRA_INDEXER_URL;
  const rpcSubscriptionsUrl =
    process.env.UMBRA_RPC_SUBSCRIPTIONS_URL || rpcUrl.replace(/^https?:\/\//, "wss://");

  const conn = new Connection(rpcUrl, "confirmed");
  const treasury = Keypair.fromSecretKey(new Uint8Array(JSON.parse(process.env.TREASURY_SECRET_KEY!)));
  const agent = deriveAgentKeypair(agentId);
  console.log(`agent ${agentId}`);
  console.log(`agent ETA/pubkey  ${agent.publicKey.toBase58()}`);

  const mintPubkey = new PublicKey(mint);
  const treasuryAta = await getAssociatedTokenAddress(mintPubkey, treasury.publicKey, false, TOKEN_PROGRAM_ID);
  const agentAta = await getAssociatedTokenAddress(mintPubkey, agent.publicKey, false, TOKEN_PROGRAM_ID);

  // How much already sits in the agent ATA, so re-runs don't double-transfer.
  let ataBalance = 0n;
  try {
    const bal = await conn.getTokenAccountBalance(agentAta);
    ataBalance = BigInt(bal.value.amount);
  } catch {
    /* ATA doesn't exist yet → 0 */
  }
  const shortfall = amount > ataBalance ? amount - ataBalance : 0n;

  // Step 1: SPL transfer treasury stablecoin -> agent ATA (treasury pays + signs).
  if (shortfall > 0n) {
    console.log(`\n[1/2] transferring ${shortfall} of ${mint}: treasury -> agent ATA ${agentAta.toBase58()}`);
    const tx = new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(treasury.publicKey, agentAta, agent.publicKey, mintPubkey, TOKEN_PROGRAM_ID),
      createTransferInstruction(treasuryAta, agentAta, treasury.publicKey, shortfall, [], TOKEN_PROGRAM_ID),
    );
    const sig1 = await sendAndConfirmTransaction(conn, tx, [treasury]);
    console.log(`      transfer sig ${sig1}`);
  } else {
    console.log(`\n[1/2] agent ATA already holds ${ataBalance} (>= ${amount}) — skipping transfer`);
  }

  // Step 2: agent self-deposits ATA -> own ETA (agent is v5-consistent).
  console.log(`\n[2/2] agent self-deposit ${amount} ATA -> ETA ...`);
  const signer = await createSignerFromPrivateKeyBytes(agent.secretKey);
  const client = await getUmbraClient({ signer, network, rpcUrl, rpcSubscriptionsUrl, indexerApiEndpoint });
  const deposit = getATAIntoETADirectDepositorFunction({ client });
  const started = Date.now();
  const result = await deposit(address(agent.publicKey.toBase58()), address(mint), createU64({ value: amount }));
  console.log(`      done in ${Date.now() - started}ms`);
  console.log(`      queueSignature  ${String(result.queueSignature)}`);
  const cb = result.callback;
  const cbSig = cb && "signature" in cb ? cb.signature : undefined;
  console.log(`      callbackStatus  ${cb?.status ?? "(none)"}`);
  console.log(`      callbackSig     ${String(cbSig ?? "(none)")}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
