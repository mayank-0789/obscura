/**
 * Cross-instance replay guard. Default is in-memory (single process). For
 * multi-instance, pass a Redis-backed impl (e.g. SET NX PX) to block replays.
 */
export interface ReplayStore {
  /** Reserve `queueSignature` for `ttlMs`. Returns true if newly reserved
   *  (proceed), false if already present (replay). Must be atomic. */
  reserve(queueSignature: string, ttlMs: number): boolean | Promise<boolean>;
  /** Release a reservation when downstream verification fails. */
  release(queueSignature: string): void | Promise<void>;
}

export type MerchantSdkConfig = {
  /** Merchant's Umbra ETA address (base58 pubkey). NOT a regular SPL wallet. */
  merchantEtaAddress: string;
  /** Obscura's attestation pubkey (base58). Optional — the SDK ships the hosted
   *  Obscura's key per network and verifies every payment against it (the mixer
   *  hides amount/recipient on-chain). Only set this if you self-host Obscura. */
  obscuraAttestationPublicKey?: string;
  /** Max attestation age before rejection, ms. Default 10 min. */
  attestationMaxAgeMs?: number;
  /** "solana" (mainnet) or "solana-devnet". Defaults to devnet. */
  network?: "solana" | "solana-devnet";
  /** Stablecoin mint. Defaults to canonical USDC for the selected network. */
  mint?: string;
  /** Stablecoin decimals. Default 6 (USDC/USDG). WSOL is 9. */
  decimals?: number;
  /** Solana RPC URL. Defaults to the public endpoint — bring your own for prod load. */
  rpcUrl?: string;
  /** How long a queueSig is remembered to block replay. Default 5 min. */
  replayWindowMs?: number;
  /** Replay guard store. Default in-memory; pass a Redis-backed one for
   *  multi-instance deploys. */
  replayStore?: ReplayStore;
  /** Honor X-Forwarded-Proto — set only behind a trusted TLS proxy, else it's
   *  spoofable. Default false. */
  trustProxy?: boolean;
};

export type ChargeConfig = {
  /** Atomic-unit price string. "10000" for $0.01 USDC. */
  amount: string;
  /** Description shown in the 402 body. */
  description?: string;
  /** Response MIME advertised in 402. Default application/json. */
  mimeType?: string;
  /** Client-side max wait for payment (s). Default 300. */
  maxTimeoutSeconds?: number;
  /** Override SDK-default mint+decimals for this route only. */
  asset?: { address: string; decimals: number };
};
