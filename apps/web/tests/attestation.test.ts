import { describe, it, expect } from "vitest";
import {
  signAttestation,
  getAttestationPublicKey,
  type AttestationFields,
} from "../lib/attestation";

// S2: the backend signs each payment so merchants can verify it (the mixer hides
// recipient/amount on-chain). This golden vector is IDENTICAL to the merchant
// SDK's verify test — if either canonical message builder drifts, one side's
// golden assertion fails. The pinned signature is what the merchant SDK verifies.
const GOLDEN_SECRET_B64 =
  "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwfqSmxj4pxSCr71UHsTLsX5lUd2rr6+e5JCHuppFEbSLA==";
const GOLDEN_SIG =
  "Q2OX6G3Z15PrBw462kadtDt6rlkPBuRcGr+9bUiYht9FS9O8iksUCw7Tj64fpSuBXqtkdZL9Dn3WRpsiSi2MAg==";
const GOLDEN_FIELDS: AttestationFields = {
  network: "solana-devnet",
  asset: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  amount: "10000",
  recipient: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
  resource: "https://merchant.example.com/article/1",
  queueSignature: "5h2kQ1exampleSigDoesNotNeedToBeRealForGoldenVector1111111111",
  attestedAt: "1750000000000",
};

describe("signAttestation (S2)", () => {
  it("produces the golden signature (canonical message matches the merchant SDK)", () => {
    expect(signAttestation(GOLDEN_FIELDS, GOLDEN_SECRET_B64)).toBe(GOLDEN_SIG);
  });

  it("changes the signature when a signed field changes", () => {
    const other = signAttestation({ ...GOLDEN_FIELDS, amount: "20000" }, GOLDEN_SECRET_B64);
    expect(other).not.toBe(GOLDEN_SIG);
  });
});

const GOLDEN_PUBKEY = "GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB";

describe("getAttestationPublicKey (S2 — publish the pubkey for merchants)", () => {
  it("derives the base58 public key from the secret (matches the golden pubkey)", () => {
    expect(getAttestationPublicKey(GOLDEN_SECRET_B64)).toBe(GOLDEN_PUBKEY);
  });
});
