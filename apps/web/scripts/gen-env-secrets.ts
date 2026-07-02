import { Keypair, PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import { randomBytes } from "node:crypto";

// Generates one full, isolated secret set for an environment (dev/staging/prod):
// treasury keypair + Umbra master seed + attestation key. Each env MUST get its
// own set — a shared master seed derives the SAME agent/merchant keys across envs.
// Run: pnpm --filter web exec tsx scripts/gen-env-secrets.ts <dev|staging|prod>
const envName = (process.argv[2] || "dev").toLowerCase();

const treasury = Keypair.generate();
const treasurySecret = JSON.stringify(Array.from(treasury.secretKey));
const seed = randomBytes(32).toString("hex");
const att = nacl.sign.keyPair();
const attSecret = Buffer.from(att.secretKey).toString("base64");
const attPubkey = new PublicKey(att.publicKey).toBase58();

console.log(`\n=== Obscura secrets for "${envName}" — store ONLY in this env ===\n`);
console.log("TREASURY_SECRET_KEY (backend env, 64-byte JSON array):");
console.log(treasurySecret);
console.log("\nTREASURY_PUBLIC_KEY (base58 — fund this address):");
console.log(treasury.publicKey.toBase58());
console.log("\nUMBRA_AGENT_SEED_SECRET (backend env, 64 hex chars):");
console.log(seed);
console.log("\nOBSCURA_ATTESTATION_SECRET (backend env, base64):");
console.log(attSecret);
console.log("\nOBSCURA_ATTESTATION_PUBKEY (bake into merchant-sdk per network, base58):");
console.log(attPubkey);
console.log(
  `\n⚠  Never reuse these across environments. Put prod's set only in Railway's\n   production environment variables — never in a file, never in dev/staging.\n`,
);
