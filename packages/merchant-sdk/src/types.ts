export type MerchantSdkConfig = {
  /** Merchant's Umbra-side ETA address (Solana pubkey, base58). NOT a regular SPL wallet. */
  merchantEtaAddress: string;
  /**
   * Obscura's published attestation PUBLIC key (base58). REQUIRED: the mixer
   * hides recipient/amount on-chain, so the merchant verifies an Obscura-signed
   * attestation instead. Without this, a forged envelope with a borrowed
   * on-chain signature could buy access for free. Get it from Obscura's docs.
   */
  obscuraAttestationPublicKey: string;
  /** Max age of an attestation before it's rejected, ms. Default 10 min. */
  attestationMaxAgeMs?: number;
  /** "solana" (mainnet) or "solana-devnet". Defaults to devnet. */
  network?: "solana" | "solana-devnet";
  /** Stablecoin mint. Defaults to canonical USDC for the selected network. */
  mint?: string;
  /** Stablecoin decimals. Default 6 (USDC/USDG). WSOL is 9. */
  decimals?: number;
  /** Solana RPC URL. Defaults to the public endpoint — bring your own for prod load. */
  rpcUrl?: string;
  /**
   * Replay window for queueSignatures, ms. Default 5 min. NOTE: replay tracking
   * is in-memory per process — across multiple SDK instances or after a restart,
   * a captured envelope could be replayed once within this window. Single-instance
   * deployments are unaffected; a durable shared store is planned.
   */
  replayWindowMs?: number;
  /**
   * Set true ONLY when running behind a trusted TLS-terminating proxy
   * (Railway, Cloudflare, etc.). Honors `X-Forwarded-Proto` so the resource URL
   * is rebuilt as https to match the agent's request. Leave false (default) when
   * the app is directly internet-exposed — the header is otherwise spoofable.
   */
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
