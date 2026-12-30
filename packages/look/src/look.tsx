/** @jsxImportSource react */
import type { PaymentQuote, Usdc } from "@obscura/money";
import {
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useRef,
} from "react";
import { createRoot } from "react-dom/client";
import {
  type Parts,
  TheirText,
  useArrived,
  useWords,
  windowAt,
  Words,
} from "./house.tsx";
import { Dollars, LineAmount } from "./money.tsx";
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
  return (
    <p className="say">
      <Words>{children}</Words>
    </p>
  );
}

export function Note({ children }: Content) {
  return (
    <p className="note">
      <Words>{children}</Words>
    </p>
  );
}

function Icon({ path }: { path: string }) {
  return (
    <svg
      className="icon"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

export function PublicStep({ children }: Content) {
  return (
    <p className="public">
      <Icon path="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 14.7a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4z" />
      <Words>Anyone can see this step on Solana: {children}</Words>
    </p>
  );
}

const half = 500;
/** Presses made before this moment don't count, on any button. */
let notBefore = 0;
let countedInSeries = false;

function wait(until: number) {
  notBefore = Math.max(notBefore, until);
}
document.addEventListener("visibilitychange", ({ timeStamp }) => {
  wait(timeStamp + half);
});
document.addEventListener(
  "click",
  ({ detail }) => {
    if (detail === 1) countedInSeries = false;
  },
  true,
);

/** When the words of this part have been fading in for half a second. */
function fadeEnd(part: Element) {
  return Math.max(
    0,
    ...part
      .getAnimations()
      .filter(
        (move) => move instanceof CSSAnimation && move.animationName === "fade",
      )
      .map(({ startTime, effect }) =>
        startTime === null
          ? Infinity
          : Number(startTime) + Number(effect?.getComputedTiming().endTime),
      ),
  );
}
/** The same moment, for fades that are over and gone. */
const faded = new WeakMap<Element, number>();
for (const type of ["animationend", "animationcancel"] as const)
  document.addEventListener(type, ({ animationName, target, timeStamp }) => {
    if (animationName !== "fade" || !(target instanceof Element)) return;
    const cancelled = type === "animationcancel";
    faded.set(
      target,
      cancelled ? timeStamp + half : Math.min(timeStamp, fadeEnd(target)),
    );
  });

function fading(part: Element | null, at: number): boolean {
  if (part === null) return false;
  const end = Math.max(fadeEnd(part), faded.get(part) ?? 0);
  return at < end || fading(part.parentElement, at);
}

function usePress(onPress: () => void) {
  const ready = useRef(0);
  const down = useRef<{ pointer?: number; key?: number }>({});
  const reset = useCallback(() => {
    ready.current = performance.now() + half;
  }, []);
  const button = {
    ref: useWords<HTMLButtonElement>(reset),
    onPointerDown(event: MouseEvent) {
      down.current.pointer = event.timeStamp;
    },
    onKeyDown(event: KeyboardEvent) {
      if (event.repeat) event.preventDefault();
      else if (event.key === "Enter" || event.key === " ")
        down.current.key = event.timeStamp;
    },
    onClick(event: MouseEvent) {
      event.stopPropagation();
      const { detail, timeStamp, currentTarget } = event;
      const by = detail > 0 ? "pointer" : "key";
      const pressed = down.current[by] ?? timeStamp;
      delete down.current[by];
      if (
        pressed < Math.max(ready.current, notBefore) ||
        (detail > 1 && countedInSeries) ||
        fading(currentTarget, pressed)
      )
        return;
      wait(timeStamp + half);
      countedInSeries = true;
      onPress();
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
      <Words>{children}</Words>
    </Press>
  );
}

export function Link({ onPress, children }: Pressable & Content) {
  return (
    <Press kind="link" onPress={onPress}>
      <Words>{children}</Words>
    </Press>
  );
}

export function Back({ onPress }: Pressable) {
  return (
    <Press kind="back" onPress={onPress}>
      <Icon path="M14.5 5.5L8 12l6.5 6.5" />
      <span>Back</span>
    </Press>
  );
}

export function Actions({ children }: { children: Parts }) {
  return <div className="actions">{children}</div>;
}

export function Buttons({ children }: { children: Parts }) {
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
  children?: Parts;
}) {
  const { button, reset } = usePress(onPress);
  const lines = useWords<HTMLDListElement>(reset);
  return (
    <div className="pay">
      <dl className="lines" ref={lines}>
        <div>
          <dt>Fees</dt>
          <dd>
            <Dollars amount={payment.fees} />
          </dd>
        </div>
        <div>
          <dt>
            <Words>{leaves}</Words>
          </dt>
          <dd>
            <Dollars amount={payment.leaves} />
          </dd>
        </div>
        <div>
          <dt>
            <Words>{arrives}</Words>
          </dt>
          <dd>
            <Dollars amount={payment.arrives} />
          </dd>
        </div>
      </dl>
      {children}
      <button type="button" className="button" {...button}>
        <Words>
          {before} <Dollars amount={payment.amount} />
          {after !== "" && ` ${after}`}
        </Words>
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
      <Fragment key={children}>
        {children.match(/.{1,4}/g)?.map((group, index) => (
          <span key={index}>
            {group}
            <wbr />
          </span>
        ))}
      </Fragment>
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

export function People({
  title,
  people,
  onNew,
}: {
  title: string;
  people: readonly Person[];
  onNew: () => void;
}) {
  if (!useArrived()) return null;
  return (
    <nav className="people" aria-label={title}>
      <h2>
        <Words>{title}</Words>
      </h2>
      <div className="grid">
        {[...people, undefined].map((person, index) => (
          <div
            className="cell"
            key={person === undefined ? "" : `person-${person.id}`}
          >
            <i
              data-window={windowAt(person === undefined ? -1 : index)}
              aria-hidden="true"
            />
            <Press kind="window" onPress={person?.onPress ?? onNew}>
              {person === undefined ? (
                <span>Someone new</span>
              ) : (
                <TheirText>{person.name}</TheirText>
              )}
            </Press>
          </div>
        ))}
      </div>
    </nav>
  );
}
