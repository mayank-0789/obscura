/** @jsxImportSource react */
import type { PaymentQuote, Usdc } from "@obscura/money";
import { type KeyboardEvent, type ReactNode, useCallback, useRef } from "react";
import { createRoot } from "react-dom/client";
import { TheirText, useWords } from "./house.tsx";
import { dollars, LineAmount } from "./money.tsx";
import "./look.css";

export { AmountBox, TextBox } from "./boxes.tsx";
export { House, Status, Subtitle, TheirText, Title } from "./house.tsx";
export { Balance, Money } from "./money.tsx";

export function mount(app: ReactNode): void {
  const root = document.getElementById("app");
  if (root === null) throw new Error("Missing app element");
  createRoot(root).render(app);
}

type Content = { children: ReactNode };
type Pressable = { onPress: () => void };

export function Say({ children }: Content) {
  return <p className="say">{children}</p>;
}

export function Note({ children }: Content) {
  return <p className="note">{children}</p>;
}

export function PublicStep({ children }: Content) {
  return (
    <p className="public">
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 14.7a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4z" />
      </svg>
      <span>Anyone can see this step on Solana: {children}</span>
    </p>
  );
}

function usePress(onPress: () => void) {
  const ready = useRef(0);
  const reset = useCallback(() => {
    ready.current = performance.now() + 500;
  }, []);
  const button = {
    ref: useWords<HTMLButtonElement>(reset),
    onKeyDown(event: KeyboardEvent) {
      if (event.repeat) event.preventDefault();
    },
    onClick({ detail }: { detail: number }) {
      if (detail <= 1 && performance.now() >= ready.current) onPress();
    },
  };
  return { button, reset };
}

function Press({
  onPress,
  kind,
  children,
}: Pressable & Content & { kind?: string }) {
  return (
    <button type="button" className={kind} {...usePress(onPress).button}>
      {children}
    </button>
  );
}

export function Button({
  onPress,
  quiet = false,
  children,
}: Pressable & Content & { quiet?: boolean }) {
  return (
    <Press kind={quiet ? "button soft" : "button"} onPress={onPress}>
      {children}
    </Press>
  );
}

export function Link({ onPress, children }: Pressable & Content) {
  return (
    <Press kind="link" onPress={onPress}>
      {children}
    </Press>
  );
}

export function Back({ onPress }: Pressable) {
  return (
    <Press kind="back" onPress={onPress}>
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M14.5 5.5L8 12l6.5 6.5" />
      </svg>
      Back
    </Press>
  );
}

export function Actions({ children }: Content) {
  return <div className="actions">{children}</div>;
}

export function Buttons({ children }: Content) {
  return <div className="acts">{children}</div>;
}

export function Pay({
  payment,
  leaves,
  arrives,
  before,
  after = "",
  onPress,
  children,
}: Pressable & {
  payment: PaymentQuote;
  leaves: ReactNode;
  arrives: ReactNode;
  before: string;
  after?: string;
  children?: ReactNode;
}) {
  const { button, reset } = usePress(onPress);
  const lines = useWords<HTMLDListElement>(reset);
  return (
    <div className="pay">
      <dl className="lines" ref={lines}>
        <div>
          <dt>Fees</dt>
          <dd>{dollars(payment.fees)}</dd>
        </div>
        <div>
          <dt>{leaves}</dt>
          <dd>{dollars(payment.leaves)}</dd>
        </div>
        <div>
          <dt>{arrives}</dt>
          <dd>{dollars(payment.arrives)}</dd>
        </div>
      </dl>
      {children}
      <button type="button" className="button" {...button}>
        {`${before} ${dollars(payment.amount)} ${after}`.trim()}
      </button>
    </div>
  );
}

type Person = Pressable & { id: string; name: string };
type Row = Person & { note: string; amount: Usdc; direction: "in" | "out" };

export function Choices({ choices }: { choices: readonly Person[] }) {
  return (
    <ul className="rows choices">
      {choices.map(({ id, name, onPress }) => (
        <li key={id}>
          <Press onPress={onPress}>
            <TheirText>{name}</TheirText>
          </Press>
        </li>
      ))}
    </ul>
  );
}

export function Address({ children }: { children: string }) {
  return (
    <p className="address" translate="no">
      {children.match(/.{1,4}/g)?.map((group, index) => (
        <span key={index}>
          {index > 0 && <wbr />}
          {group}
        </span>
      ))}
    </p>
  );
}

export function Payments({ payments }: { payments: readonly Row[] }) {
  return (
    <ul className="rows">
      {payments.map(({ id, name, note, amount, direction, onPress }) => (
        <li key={id}>
          <Press onPress={onPress}>
            <span>
              <b>
                <TheirText>{name}</TheirText>
              </b>
              <span>
                <TheirText>{note}</TheirText>
              </span>
            </span>
            <LineAmount amount={amount} direction={direction} />
          </Press>
        </li>
      ))}
    </ul>
  );
}

const windows = ["a", "b", "c", "d", "e"];

export function People({
  title,
  people,
  onNew,
}: {
  title: string;
  people: readonly Person[];
  onNew: () => void;
}) {
  return (
    <nav className="people" aria-label={title}>
      <h2>{title}</h2>
      <div className="grid">
        {people.map(({ id, name, onPress }, index) => (
          <Press key={id} kind="window" onPress={onPress}>
            <i
              data-window={windows[index % windows.length]}
              aria-hidden="true"
            />
            <TheirText>{name}</TheirText>
          </Press>
        ))}
        <Press kind="window" onPress={onNew}>
          <i data-window="off" className="plus" aria-hidden="true" />
          Someone new
        </Press>
      </div>
    </nav>
  );
}
