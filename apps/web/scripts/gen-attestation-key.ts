import nacl from "tweetnacl";
import { PublicKey } from "@solana/web3.js";

// Generates the Obscura payment-attestation ed25519 keypair (S2).
//   - SECRET goes in the backend env as OBSCURA_ATTESTATION_SECRET.
//   - PUBKEY is published for merchants to set as obscuraAttestationPublicKey.
// Run: pnpm --filter web exec tsx scripts/gen-attestation-key.ts
const kp = nacl.sign.keyPair();
const secretB64 = Buffer.from(kp.secretKey).toString("base64");
const pubB58 = new PublicKey(kp.publicKey).toBase58();

console.log("OBSCURA_ATTESTATION_SECRET (backend env, base64):");
console.log(secretB64);
console.log();
console.log("OBSCURA_ATTESTATION_PUBKEY (publish to merchants, base58):");
console.log(pubB58);
