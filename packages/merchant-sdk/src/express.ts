import { Connection, PublicKey } from "@solana/web3.js";
import type { ChargeConfig, MerchantSdkConfig, ReplayStore } from "./types.js";
import { checkAttestation } from "./attestation.js";

type ExpressLikeReq = {
  headers: Record<string, string | string[] | undefined>;
  method?: string;
  originalUrl?: string;
  url?: string;
  protocol?: string;
  get?: (header: string) => string | undefined;
};

type ExpressLikeRes = {
  statusCode: number;
  setHeader: (name: string, value: string) => void;
  status: (code: number) => ExpressLikeRes;
  json: (body: unknown) => ExpressLikeRes;
  send: (body?: unknown) => ExpressLikeRes;
};

type NextFn = (err?: unknown) => void;
type Middleware = (
  req: ExpressLikeReq,
  res: ExpressLikeRes,
  next: NextFn,
) => void | Promise<void>;

// Obscura's devnet stablecoin is dUSDC (its mixer allowlist), NOT the standard
// devnet USDC — default to it so devnet merchants never override `mint`.
const DEFAULT_DEVNET_USDC = "4oG4sjmopf5MzvTHLE8rpVJ2uyczxfsw2K84SUTpNDx7";
const DEFAULT_MAINNET_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const DEFAULT_DEVNET_RPC = "https://api.devnet.solana.com";
const DEFAULT_MAINNET_RPC = "https://api.mainnet-beta.solana.com";
// Obscura's hosted attestation pubkeys (public keys — safe to ship). Merchants
// verifying against the hosted Obscura don't pass obscuraAttestationPublicKey;
// self-hosters override it. The mainnet key is baked once that keyset exists.
const DEFAULT_DEVNET_ATTESTATION_PUBKEY =
  "2UGEMKepfksDSHQX7EZb6sLeZcdsMy3egz8WWunb9uVm";
const DEFAULT_MAINNET_ATTESTATION_PUBKEY = "";
const DEFAULT_REPLAY_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_ATTESTATION_MAX_AGE_MS = 10 * 60 * 1000;
const PAYMENT_SCHEME = "umbra-mixer-v1" as const;
// Cap the header before decode so a huge PAYMENT-SIGNATURE can't burn CPU/memory.
const MAX_PAYMENT_HEADER_BYTES = 8 * 1024;

// Deliberate x402 deviations, safe because both Obscura SDKs are first-party:
// retry header is PAYMENT-SIGNATURE (not X-PAYMENT), and the 402 body nests
// resource/mimeType per requirement. Revisit before opening to generic clients.

export type PaymentRequirements = {
  scheme: "exact";
  network: "solana" | "solana-devnet";
  asset: string;
  amount: string;
  payTo: string;
  resource: string;
  maxTimeoutSeconds: number;
  description?: string;
  mimeType: string;
};

type UmbraMixerEnvelope = {
  scheme: typeof PAYMENT_SCHEME;
  network: string;
  asset: string;
  amount: string;
  recipientEtaAddress: string;
  resource: string;
  queueSignature: string;
  callbackSignature?: string;
  /** Obscura's ed25519 signature over the payment (base64). */
  attestation?: string;
  /** Unix-ms string of when the attestation was signed. */
  attestedAt?: string;
};

// Cap on retained entries so traffic can't grow the map without bound between
// expiries. Oldest-first eviction. Multi-instance deploys need a Redis ReplayStore.
const MAX_REPLAY_ENTRIES = 50_000;

/** Single-process replay guard, the SDK default. See ReplayStore. */
export class InMemoryReplayStore implements ReplayStore {
  #seen = new Map<string, number>();
  reserve(queueSignature: string, ttlMs: number): boolean {
    const now = Date.now();
    for (const [sig, when] of this.#seen) {
      if (now - when > ttlMs) this.#seen.delete(sig);
    }
    if (this.#seen.has(queueSignature)) return false;
    // If still at the cap after expiry, drop the oldest entries.
    while (this.#seen.size >= MAX_REPLAY_ENTRIES) {
      const oldest = this.#seen.keys().next().value;
      if (oldest === undefined) break;
      this.#seen.delete(oldest);
    }
    this.#seen.set(queueSignature, now);
    return true;
  }
  release(queueSignature: string): void {
    this.#seen.delete(queueSignature);
  }
}

export type ObscuraMerchantClient = {
  charge: (config: ChargeConfig) => Middleware;
};

export function obscura(config: MerchantSdkConfig): ObscuraMerchantClient {
  if (!config.merchantEtaAddress) {
    throw new Error("@obscura-app/merchant-sdk: merchantEtaAddress is required");
  }
  if (!isValidPubkey(config.merchantEtaAddress)) {
    throw new Error(
      "@obscura-app/merchant-sdk: merchantEtaAddress is not a valid Solana pubkey",
    );
  }
  const network = config.network ?? "solana-devnet";
  const decimals = config.decimals ?? 6;
  const mint =
    config.mint ??
    (network === "solana" ? DEFAULT_MAINNET_USDC : DEFAULT_DEVNET_USDC);
  const rpcUrl =
    config.rpcUrl ??
    (network === "solana" ? DEFAULT_MAINNET_RPC : DEFAULT_DEVNET_RPC);

  // Baked per network so merchants don't supply Obscura's internal key. Override
  // only if you self-host Obscura.
  const attestationPublicKey =
    config.obscuraAttestationPublicKey ??
    (network === "solana"
      ? DEFAULT_MAINNET_ATTESTATION_PUBKEY
      : DEFAULT_DEVNET_ATTESTATION_PUBKEY);
  if (!isValidPubkey(attestationPublicKey)) {
    throw new Error(
      network === "solana"
        ? "@obscura-app/merchant-sdk: obscuraAttestationPublicKey is required on mainnet"
        : "@obscura-app/merchant-sdk: obscuraAttestationPublicKey is not a valid Solana pubkey",
    );
  }
  const replayWindowMs = config.replayWindowMs ?? DEFAULT_REPLAY_WINDOW_MS;
  const trustProxy = config.trustProxy ?? false;
  const attestationMaxAgeMs =
    config.attestationMaxAgeMs ?? DEFAULT_ATTESTATION_MAX_AGE_MS;

  const connection = new Connection(rpcUrl, "confirmed");
  const replayStore = config.replayStore ?? new InMemoryReplayStore();

  const defaultAsset = { address: mint, decimals };

  return {
    charge(charge) {
      const asset = charge.asset ?? defaultAsset;

      return async (req, res, next) => {
        try {
          const resourceUrl = buildResourceUrl(req, { trustProxy });
          const paymentHeader = extractPaymentHeader(req.headers);

          if (!paymentHeader) {
            const requirements: PaymentRequirements = {
              scheme: "exact",
              network,
              asset: asset.address,
              amount: charge.amount,
              payTo: config.merchantEtaAddress,
              resource: resourceUrl,
              maxTimeoutSeconds: charge.maxTimeoutSeconds ?? 300,
              mimeType: charge.mimeType ?? "application/json",
              ...(charge.description ? { description: charge.description } : {}),
            };
            const body = { x402Version: 2, accepts: [requirements] };
            const encoded = Buffer.from(JSON.stringify(body)).toString(
              "base64",
            );
            res.setHeader("PAYMENT-REQUIRED", encoded);
            res.status(402).json(body);
            return;
          }

          const verification = await verifyEnvelope({
            paymentHeader,
            merchantEta: config.merchantEtaAddress,
            expectedAsset: asset.address,
            expectedAmount: charge.amount,
            expectedNetwork: network,
            resourceUrl,
            replayStore,
            replayWindowMs,
            connection,
            obscuraAttestationPublicKey: attestationPublicKey,
            attestationMaxAgeMs,
          });

          if (!verification.ok) {
            // 503 (retry) for transient failures; 400 for a bad envelope. Never
            // 402 — that would wrongly tell the agent to pay again.
            const status = verification.retryable ? 503 : 400;
            res.status(status).json({
              error: verification.retryable
                ? "verification_unavailable"
                : "invalid_payment",
              reason: verification.reason,
            });
            return;
          }

          const settlement = {
            scheme: PAYMENT_SCHEME,
            queueSignature: verification.queueSignature,
            callbackSignature: verification.callbackSignature,
            recipient: config.merchantEtaAddress,
            amount: charge.amount,
            asset: asset.address,
          };
          res.setHeader(
            "X-Payment-Response",
            Buffer.from(JSON.stringify(settlement)).toString("base64"),
          );
          exposeSettlement(res, settlement);
          next();
        } catch (err) {
          next(err);
        }
      };
    },
  };
}

interface VerifyContext {
  paymentHeader: string;
  merchantEta: string;
  expectedAsset: string;
  expectedAmount: string;
  expectedNetwork: PaymentRequirements["network"];
  resourceUrl: string;
  replayStore: ReplayStore;
  replayWindowMs: number;
  connection: Connection;
  obscuraAttestationPublicKey: string;
  attestationMaxAgeMs: number;
}

type VerifyResult =
  | { ok: true; queueSignature: string; callbackSignature?: string }
  // `retryable` = a transient failure (RPC blip, replay store down), not a bad
  // envelope → caller answers 503 (agent retries) rather than terminal 400.
  | { ok: false; reason: string; retryable?: boolean };

// Verify the envelope against route config, the attestation, replay, and on-chain
// state. Exported for tests (not re-exported from the package index).
export async function verifyEnvelope(ctx: VerifyContext): Promise<VerifyResult> {
  // Bound the header before any decode — cheap DoS guard.
  if (ctx.paymentHeader.length > MAX_PAYMENT_HEADER_BYTES) {
    return { ok: false, reason: "payment header too large" };
  }

  let envelope: UmbraMixerEnvelope;
  try {
    const raw = Buffer.from(ctx.paymentHeader, "base64").toString("utf8");
    envelope = JSON.parse(raw) as UmbraMixerEnvelope;
  } catch {
    return { ok: false, reason: "envelope is not valid base64 JSON" };
  }

  if (envelope.scheme !== PAYMENT_SCHEME) {
    return { ok: false, reason: `unsupported scheme: ${envelope.scheme}` };
  }
  if (envelope.network !== ctx.expectedNetwork) {
    return {
      ok: false,
      reason: `network mismatch: envelope is ${envelope.network}, route expects ${ctx.expectedNetwork}`,
    };
  }
  if (envelope.recipientEtaAddress !== ctx.merchantEta) {
    return {
      ok: false,
      reason: "recipientEtaAddress does not match merchant ETA",
    };
  }
  if (envelope.asset !== ctx.expectedAsset) {
    return { ok: false, reason: "asset mint does not match route" };
  }
  if (envelope.amount !== ctx.expectedAmount) {
    return { ok: false, reason: "amount does not match route" };
  }
  if (envelope.resource !== ctx.resourceUrl) {
    return { ok: false, reason: "resource URL does not match request" };
  }
  if (!envelope.queueSignature) {
    return { ok: false, reason: "queueSignature missing" };
  }

  // The mixer hides recipient/amount on-chain, so verify Obscura's signature;
  // a forged or borrowed envelope has no valid signature and is rejected.
  const attestation = checkAttestation(
    envelope,
    ctx.obscuraAttestationPublicKey,
    ctx.attestationMaxAgeMs,
    Date.now(),
  );
  if (!attestation.ok) {
    return { ok: false, reason: attestation.reason };
  }

  // Remember the sig for as long as the envelope stays acceptable, else it could
  // be replayed in the gap between the replay and freshness windows. Reserve up
  // front so a concurrent duplicate sees it in-flight; release on failure.
  const replayTtl = Math.max(ctx.replayWindowMs, ctx.attestationMaxAgeMs);
  let reserved: boolean;
  try {
    reserved = await ctx.replayStore.reserve(envelope.queueSignature, replayTtl);
  } catch (err) {
    // Replay store down (e.g. Redis blip) — transient, not a bad envelope.
    return {
      ok: false,
      retryable: true,
      reason: `replay store unavailable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!reserved) {
    return { ok: false, reason: "queueSignature already used (replay)" };
  }

  let verified = false;
  try {
    let queueTx: Awaited<ReturnType<Connection["getTransaction"]>>;
    try {
      queueTx = await ctx.connection.getTransaction(envelope.queueSignature, {
        maxSupportedTransactionVersion: 0,
        commitment: "confirmed",
      });
    } catch (err) {
      return {
        ok: false,
        retryable: true,
        reason: `RPC error fetching queue tx: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (!queueTx) {
      // Retryable, NOT terminal. The agent's backend already awaited settlement
      // before handing over this envelope, so "not found" here is almost always
      // RPC propagation lag on our side. Answering 400 would tell an agent that
      // has already been debited that its payment was invalid, with no refund
      // path. 503 lets it retry the request it already paid for.
      return {
        ok: false,
        retryable: true,
        reason: "queue tx not visible on this RPC yet (propagation lag)",
      };
    }
    if (queueTx.meta?.err) {
      return {
        ok: false,
        reason: `queue tx failed on chain: ${JSON.stringify(queueTx.meta.err)}`,
      };
    }

    if (envelope.callbackSignature) {
      try {
        const cbTx = await ctx.connection.getTransaction(
          envelope.callbackSignature,
          { maxSupportedTransactionVersion: 0, commitment: "confirmed" },
        );
        if (!cbTx) {
          return { ok: false, reason: "callback tx not found on chain" };
        }
        if (cbTx.meta?.err) {
          return {
            ok: false,
            reason: `callback tx failed on chain: ${JSON.stringify(cbTx.meta.err)}`,
          };
        }
      } catch (err) {
        return {
          ok: false,
          retryable: true,
          reason: `RPC error fetching callback tx: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    verified = true;
    return {
      ok: true,
      queueSignature: envelope.queueSignature,
      ...(envelope.callbackSignature
        ? { callbackSignature: envelope.callbackSignature }
        : {}),
    };
  } finally {
    // Never let a release failure escape and mask the real result.
    if (!verified) {
      try {
        await ctx.replayStore.release(envelope.queueSignature);
      } catch {
        // best-effort; the entry expires on its own TTL
      }
    }
  }
}

function extractPaymentHeader(
  headers: Record<string, string | string[] | undefined>,
): string | undefined {
  // Case-insensitive: Express lowercases headers, but other adapters may pass
  // the documented PAYMENT-SIGNATURE casing verbatim.
  let raw: string | string[] | undefined;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === "payment-signature") {
      raw = headers[key];
      break;
    }
  }
  if (Array.isArray(raw)) return raw[0];
  return raw;
}

function isValidPubkey(s: string): boolean {
  try {
    new PublicKey(s);
    return true;
  } catch {
    return false;
  }
}

function exposeSettlement(res: ExpressLikeRes, settlement: unknown): void {
  const locals = (res as unknown as { locals?: Record<string, unknown> })
    .locals;
  if (locals && typeof locals === "object") {
    locals.obscuraSettlement = settlement;
  }
}

export function buildResourceUrl(
  req: ExpressLikeReq,
  opts?: { trustProxy?: boolean },
): string {
  const headerHost = req.headers["host"];
  const rawHost = Array.isArray(headerHost) ? headerHost[0] : headerHost;
  const host = req.get?.("host") ?? rawHost ?? "localhost";
  // Behind a TLS proxy req.protocol is "http"; honor X-Forwarded-Proto only when
  // trustProxy is set (the header is spoofable on a directly-exposed app).
  let proto = req.protocol ?? "http";
  if (opts?.trustProxy) {
    const fwd = req.headers["x-forwarded-proto"];
    const fwdProto = Array.isArray(fwd) ? fwd[0] : fwd;
    if (fwdProto) proto = fwdProto.split(",")[0]!.trim();
  }
  const path = req.originalUrl ?? req.url ?? "/";
  return `${proto}://${host}${path}`;
}
