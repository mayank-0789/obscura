/** @jsxImportSource react */
import { formatUsdc, type Usdc } from "@obscura/money";
import {
  createContext,
  type CSSProperties,
  Fragment,
  type ReactNode,
  useContext,
} from "react";

export const HideAmounts = createContext(false);

export function fit(
  characters: number,
): CSSProperties & { "--characters": number } {
  return { "--characters": characters };
}

function formatDollars(amount: Usdc) {
  return `$${formatUsdc(amount)}`;
}

type Amount = { amount: Usdc };
type Direction = "in" | "out";

export function Dollars({ amount }: Amount) {
  const value = formatDollars(amount);
  return (
    <span translate="no">
      <span key={value}>{value}</span>
    </span>
  );
}

function readAs(words: string, shown: ReactNode, characters?: number) {
  return (
    <Fragment key={words}>
      <span className="spoken">{words}</span>
      <span
        aria-hidden="true"
        style={characters === undefined ? undefined : fit(characters)}
      >
        {shown}
      </span>
    </Fragment>
  );
}

function AmountText({ children }: { children: ReactNode }) {
  return useContext(HideAmounts) ? readAs("Amount hidden", "•••") : children;
}

export function Money({ amount }: Amount) {
  return (
    <b translate="no">
      <AmountText>
        <Dollars amount={amount} />
      </AmountText>
    </b>
  );
}

export function Balance({ amount }: Amount) {
  const value = formatDollars(amount);
  const point = value.indexOf(".");
  const decimals = value.slice(point);
  return (
    <p className="amount" translate="no">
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
  const value = formatDollars(amount);
  const incoming = direction === "in";
  return (
    <strong translate="no">
      <AmountText>
        {readAs(
          `${incoming ? "plus" : "minus"} ${value}`,
          (incoming ? "+" : "−") + value,
        )}
      </AmountText>
    </strong>
  );
}
