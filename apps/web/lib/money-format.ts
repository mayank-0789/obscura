// Display ticker for whatever STABLECOIN_MINT currently points at.
export const STABLECOIN_TICKER = "USDC";

export function formatUsdg(micros: string | bigint): string {
  const amount = Number(toBigInt(micros)) / 1_000_000;
  return amount.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function toBigInt(v: string | bigint): bigint {
  return typeof v === "bigint" ? v : BigInt(v);
}
