/** @jsxImportSource react */
import { formatUsdc, type Usdc } from "@obscura/money";
import {
  createContext,
  type CSSProperties,
  type ReactNode,
  useContext,
} from "react";

export const HideAmounts = createContext(false);

export function fit(
  characters: number,
): CSSProperties & { "--characters": number } {
  return { "--characters": characters };
}

export function dollars(amount: Usdc) {
  return `$${formatUsdc(amount)}`;
}

type Amount = { amount: Usdc };
type Direction = "in" | "out";

function readAs(words: string, shown: ReactNode, characters?: number) {
  return (
    <>
      <span className="spoken">{words}</span>
      <span
        aria-hidden="true"
        style={characters === undefined ? undefined : fit(characters)}
      >
        {shown}
      </span>
    </>
  );
}

function AmountText({
  amount,
  kind,
}: Amount & { kind: "inline" | "balance" | Direction }) {
  if (useContext(HideAmounts)) return readAs("Amount hidden", "•••");
  const value = dollars(amount);
  if (kind === "inline") return value;
  if (kind === "balance") {
    const point = value.indexOf(".");
    const decimals = value.slice(point);
    return readAs(
      `${value} USDC`,
      <>
        {value.slice(0, point)}
        <small>{decimals}</small>
      </>,
      point + decimals.length / 2,
    );
  }
  const incoming = kind === "in";
  return readAs(
    `${incoming ? "plus" : "minus"} ${value}`,
    (incoming ? "+" : "−") + value,
    value.length + 1,
  );
}

export function Money({ amount }: Amount) {
  return (
    <b>
      <AmountText amount={amount} kind="inline" />
    </b>
  );
}

export function Balance({ amount }: Amount) {
  return (
    <p className="amount">
      <AmountText amount={amount} kind="balance" />
    </p>
  );
}

export function LineAmount({
  amount,
  direction,
}: Amount & { direction: Direction }) {
  return (
    <strong>
      <AmountText amount={amount} kind={direction} />
    </strong>
  );
}
