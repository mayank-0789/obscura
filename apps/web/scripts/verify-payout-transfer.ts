import "dotenv/config";
import { createHmac, randomUUID } from "node:crypto";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddress,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction,
} from "@solana/spl-token";

// Verifies STEP 2 of the two-step cash-out: a merchant's derived keypair signing an
// SPL transfer from ITS OWN ATA → an external payout wallet's ATA. (Step 1, the
// Umbra ETA→own-ATA withdraw, is already proven by the main probe.)
const RPC = process.env.HELIUS_RPC_URL!;
const MINT = new PublicKey(process.env.STABLECOIN_MINT!);
const DEC = Number(process.env.STABLECOIN_DECIMALS ?? "6");
const conn = new Connection(RPC, "confirmed");
const treasury = Keypair.fromSecretKey(
  new Uint8Array(JSON.parse(process.env.TREASURY_SECRET_KEY!)),
);
const usd = (m: bigint) => (Number(m) / 10 ** DEC).toFixed(DEC);

function deriveMerchant(id: string): Keypair {
  const mac = createHmac("sha256", process.env.UMBRA_AGENT_SEED_SECRET!);
  mac.update("umbra/v1/merchant-signing-key|");
  mac.update(id);
  return Keypair.fromSeed(mac.digest());
}

async function ataBal(owner: PublicKey): Promise<bigint> {
  const ata = await getAssociatedTokenAddress(MINT, owner, false, TOKEN_PROGRAM_ID);
  try {
    return BigInt((await conn.getTokenAccountBalance(ata)).value.amount);
  } catch {
    return 0n;
  }
}

async function main() {
  const merchantId = randomUUID();
  const merchant = deriveMerchant(merchantId);
  const payout = Keypair.generate();
  const FUND = 25_000_000n; // 25 dUSDC simulating step-1 output sitting in merchant ATA
  console.log(`merchant ${merchant.publicKey.toBase58()}`);
  console.log(`payout   ${payout.publicKey.toBase58()}`);

  // Fund merchant SOL (it signs step 2 + pays gas).
  await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: treasury.publicKey,
        toPubkey: merchant.publicKey,
        lamports: Math.round(0.03 * LAMPORTS_PER_SOL),
      }),
    ),
    [treasury],
  );

  // Simulate step-1 output: put dUSDC in the merchant's own ATA (treasury transfer).
  const merchantAta = await getAssociatedTokenAddress(MINT, merchant.publicKey, false, TOKEN_PROGRAM_ID);
  const treasuryAta = await getAssociatedTokenAddress(MINT, treasury.publicKey, false, TOKEN_PROGRAM_ID);
  await sendAndConfirmTransaction(
    conn,
    new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(treasury.publicKey, merchantAta, merchant.publicKey, MINT, TOKEN_PROGRAM_ID),
      createTransferInstruction(treasuryAta, merchantAta, treasury.publicKey, FUND, [], TOKEN_PROGRAM_ID),
    ),
    [treasury],
  );
  console.log(`\nmerchant ATA after seed   ${usd(await ataBal(merchant.publicKey))}`);
  console.log(`payout ATA before         ${usd(await ataBal(payout.publicKey))}`);

  // STEP 2: merchant-signed sweep of its FULL ATA balance → payout wallet ATA.
  // Resumable by design: always transfers the current ATA balance, treasury creates
  // the payout ATA (rent), merchant signs the transfer + pays gas.
  const payoutAta = await getAssociatedTokenAddress(MINT, payout.publicKey, false, TOKEN_PROGRAM_ID);
  const sweepAmount = await ataBal(merchant.publicKey);
  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(treasury.publicKey, payoutAta, payout.publicKey, MINT, TOKEN_PROGRAM_ID),
    createTransferInstruction(merchantAta, payoutAta, merchant.publicKey, sweepAmount, [], TOKEN_PROGRAM_ID),
  );
  // treasury pays ATA rent + tx fee for the create; merchant authorizes the transfer.
  const sig = await sendAndConfirmTransaction(conn, tx, [treasury, merchant]);
  console.log(`\nstep-2 transfer sig       ${sig}`);
  console.log(`merchant ATA after        ${usd(await ataBal(merchant.publicKey))}`);
  console.log(`payout ATA after          ${usd(await ataBal(payout.publicKey))}`);
  console.log(
    `\n==> ${(await ataBal(payout.publicKey)) === FUND ? "PASS — payout received the full amount" : "CHECK — payout balance != funded"}`,
  );
  process.exit(0);
}

main().catch((e) => {
  console.error("VERIFY FAILED:", e);
  process.exit(1);
});
