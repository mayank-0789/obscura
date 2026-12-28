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

function AmountText({ children }: { children: ReactNode }) {
  return useContext(HideAmounts) ? readAs("Amount hidden", "•••") : children;
}

export function Money({ amount }: Amount) {
  return (
    <b>
      <AmountText>{dollars(amount)}</AmountText>
    </b>
  );
}

export function Balance({ amount }: Amount) {
  const value = dollars(amount);
  const point = value.indexOf(".");
  const decimals = value.slice(point);
  return (
    <p className="amount">
      <AmountText>
        {readAs(
          `${value} USDC`,
          <>
            {value.slice(0, point)}
            <small>{decimals}</small>
          </>,
          point + decimals.length / 2,
        )}
      </AmountText>
    </p>
  );
}

export function LineAmount({
  amount,
  direction,
}: Amount & { direction: Direction }) {
  const value = dollars(amount);
  const incoming = direction === "in";
  return (
    <strong>
      <AmountText>
        {readAs(
          `${incoming ? "plus" : "minus"} ${value}`,
          (incoming ? "+" : "−") + value,
        )}
      </AmountText>
    </strong>
  );
}
