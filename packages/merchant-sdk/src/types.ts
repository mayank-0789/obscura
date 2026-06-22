/**
 * Cross-instance replay guard. The default is in-memory (single process). For a
 * multi-instance deploy, pass a Redis-backed implementation (e.g. SET NX PX) so a
 * paid envelope can't be replayed once per instance inside the freshness window.
 */
export interface ReplayStore {
  /** Reserve `queueSignature` for `ttlMs`. Returns true if newly reserved
   *  (proceed), false if already present (replay). Must be atomic. */
  reserve(queueSignature: string, ttlMs: number): boolean | Promise<boolean>;
  /** Release a reservation when downstream verification fails. */
  release(queueSignature: string): void | Promise<void>;
}

export type MerchantSdkConfig = {
  /** Merchant's Umbra-side ETA address (Solana pubkey, base58). NOT a regular SPL wallet. */
  merchantEtaAddress: string;
  // Obscura's published attestation pubkey (base58). Required — the SDK verifies
  // each payment against it (the mixer hides amount/recipient on-chain).
  obscuraAttestationPublicKey: string;
  // Max age of an attestation before it's rejected, ms. Default 10 min.
  attestationMaxAgeMs?: number;
  /** "solana" (mainnet) or "solana-devnet". Defaults to devnet. */
  network?: "solana" | "solana-devnet";
  /** Stablecoin mint. Defaults to canonical USDC for the selected network. */
  mint?: string;
  /** Stablecoin decimals. Default 6 (USDC/USDG). WSOL is 9. */
  decimals?: number;
  /** Solana RPC URL. Defaults to the public endpoint — bring your own for prod load. */
  rpcUrl?: string;
  // How long a queueSig is remembered to block replay. Default 5 min.
  replayWindowMs?: number;
  // Replay guard store. Default in-memory (single process). Pass a Redis-backed
  // ReplayStore for multi-instance deploys.
  replayStore?: ReplayStore;
  // Honor X-Forwarded-Proto — set only behind a trusted TLS proxy (Railway etc.),
  // else it's spoofable. Default false.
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
