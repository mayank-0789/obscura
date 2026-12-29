/** @jsxImportSource react */
import {
  Children,
  createContext,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { HideAmounts } from "./money.tsx";

function Sign() {
  return (
    <svg width="19" height="32" viewBox="0 0 19 32" aria-hidden="true">
      <rect width="19" height="32" rx="9.5" />
      <rect
        className="slit"
        x="10.7"
        y="5.2"
        width="2.5"
        height="21.6"
        rx="1.25"
      />
    </svg>
  );
}

export function useWords<T extends HTMLElement>(
  onChange: (text: string) => void,
) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return undefined;
    const read = () => onChange(element.textContent);
    read();
    const observer = new MutationObserver(read);
    observer.observe(element, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return () => observer.disconnect();
  }, [onChange]);
  return ref;
}

type Shape =
  | string
  | null
  | Shape[]
  | { kind: string; key: string | null; children: Shape };

function shape(node: ReactNode): Shape {
  if (isValidElement<{ children?: ReactNode }>(node))
    return {
      kind: typeof node.type,
      key: node.key,
      children: shape(node.props.children),
    };
  if (typeof node === "object" && node !== null && Symbol.iterator in node)
    return Array.from(node, shape);
  return typeof node === "string" ||
    typeof node === "number" ||
    typeof node === "bigint"
    ? String(node)
    : null;
}

export function Words({ children }: { children: ReactNode }) {
  if (Children.toArray(children).every((child) => child === "")) return null;
  return <span key={JSON.stringify(shape(children))}>{children}</span>;
}

export function Status({
  waiting = false,
  children,
}: {
  waiting?: boolean;
  children?: ReactNode;
}) {
  const [words, setWords] = useState("");
  const region = useWords<HTMLOutputElement>(setWords);
  return (
    <output ref={region} className={waiting ? "waiting" : undefined}>
      {waiting && <Sign key={`sign:${words}`} />}
      <Words>{children}</Words>
    </output>
  );
}

const Mounted = createContext({ current: false });

type Part = ReactElement | false | null | undefined;
export type Parts = Part | readonly Part[];

export function House({
  place,
  hideAmounts = false,
  people,
  children,
}: {
  place: "street" | "room" | "door";
  hideAmounts?: boolean;
  people?: Parts;
  children: Parts;
}) {
  const ready = useRef(false);
  useLayoutEffect(() => {
    ready.current = true;
  }, []);
  return (
    <HideAmounts value={hideAmounts}>
      <div className={`place ${place} ${place === "room" ? "paper" : "wall"}`}>
        <div className="scene" aria-hidden="true">
          <div className="street">
            {["a", "b", "off", "you", "e", "c"].map((picture) => (
              <i key={picture} data-window={picture} />
            ))}
          </div>
          <div className="room">
            {(people == null || people === false) && <i data-window="a" />}
          </div>
          <div className="door" />
        </div>
        <header className="top">
          <span className="logo">
            <Sign />
            Obscura
          </span>
        </header>
        <main className="words">
          <Mounted value={ready}>{children}</Mounted>
        </main>
        {people}
      </div>
    </HideAmounts>
  );
}

type Heading = { action?: Parts; children: ReactNode };

export function Title({
  size = "title",
  action,
  children,
}: Heading & { size?: "hero" | "headline" | "title" | "small" }) {
  const ready = useContext(Mounted);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (ready.current && document.activeElement === document.body)
      heading.current?.focus();
  }, [ready]);
  const title = (
    <h1 ref={heading} className={size} tabIndex={-1}>
      <Words>{children}</Words>
    </h1>
  );
  return action === undefined ? (
    title
  ) : (
    <div className="head">
      {title}
      {action}
    </div>
  );
}

export function Subtitle({ action, children }: Heading) {
  return (
    <div className="head">
      <h2>
        <Words>{children}</Words>
      </h2>
      {action}
    </div>
  );
}

export function TheirText({ children }: { children: string }) {
  return (
    <bdi translate="no">
      <span key={children}>
        {children.replace(/[\u202a-\u202e\u2066-\u2069]/g, "\ufffd")}
      </span>
    </bdi>
  );
}
