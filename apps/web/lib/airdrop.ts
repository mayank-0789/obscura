// Devnet/staging test-fund airdrop policy. Pure decision only — no env/db/chain
// I/O — so it stays a fast unit and the mainnet block is provable in isolation.
//
// The airdrop hands a fresh agent some test stablecoin (dUSDC) so beta users can
// actually exercise the top-up → spend → cash-out loop without a public faucet
// (devnet dUSDC is Umbra-minted only). The funds land in the agent's ATA and the
// normal Helius deposit sweep moves them ATA→ETA — this module never touches that.

export type UmbraNetwork = "devnet" | "mainnet" | "localnet";

export interface AirdropDecision {
  airdrop: boolean;
  reason:
    | "ok"
    | "mainnet-blocked"
    | "disabled"
    | "already-airdropped"
    | "cap-exhausted";
}

export interface AirdropInput {
  network: UmbraNetwork;
  /** Micros to hand out per agent. <= 0 disables the feature. */
  amountMicros: bigint;
  /** True if this agent already received its airdrop (idempotency). */
  alreadyAirdropped: boolean;
  /** Micros already handed out across all agents (for the cap). */
  totalAirdroppedMicros: bigint;
  /** Total-handout ceiling in micros. <= 0 means no cap. */
  capMicros: bigint;
}

export function decideAirdrop(input: AirdropInput): AirdropDecision {
  // Hard invariant: real money never gets handed out. This wins over every
  // other condition and can't be overridden by config.
  if (input.network === "mainnet") {
    return { airdrop: false, reason: "mainnet-blocked" };
  }
  if (input.amountMicros <= 0n) {
    return { airdrop: false, reason: "disabled" };
  }
  if (input.alreadyAirdropped) {
    return { airdrop: false, reason: "already-airdropped" };
  }
  if (
    input.capMicros > 0n &&
    input.totalAirdroppedMicros + input.amountMicros > input.capMicros
  ) {
    return { airdrop: false, reason: "cap-exhausted" };
  }
  return { airdrop: true, reason: "ok" };
}
