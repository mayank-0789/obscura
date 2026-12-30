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

type Place = "street" | "room" | "door";
type View = Place | number;

export function windowAt(index: number) {
  const lit = "abcde";
  return index < 0 ? "off" : lit[index % lit.length];
}

function windows(house: HTMLElement, index: number) {
  const list = house.querySelector(".people, .away");
  const pictures = Array.from(list?.querySelectorAll("i") ?? []);
  const listed =
    list?.matches(".people") === true &&
    (index === -1 || (index >= 0 && index < pictures.length - 1));
  return { list, pictures, listed, focus: pictures.at(index) ?? pictures[0] };
}

function capture(house: HTMLElement | null, from: View, to: View, chosen = 0) {
  const moves = to === "room" || (from === "room" && to !== "street");
  if (!moves || house === null) return undefined;
  const target = from === "room" ? to : from;
  const index = typeof target === "number" ? target : chosen;
  const { list, pictures, listed, focus } = windows(house, index);
  if (typeof to === "number" && !listed) return undefined;
  const other = pictures.find((node) => node !== focus);
  const grid = house.querySelector(".grid");
  const tracks = grid === null ? null : getComputedStyle(grid);
  const opacity = typeof from === "number" ? "0" : "1";
  return {
    from,
    index,
    bottom: list?.getBoundingClientRect().bottom ?? 0,
    files: pictures.map((node) => node.dataset["window"]),
    layout:
      tracks === null
        ? ""
        : `${tracks.gridTemplateRows} / ${tracks.gridTemplateColumns}`,
    box: focus?.getBoundingClientRect(),
    opacity: other === undefined ? opacity : getComputedStyle(other).opacity,
  };
}

type Move = ReturnType<typeof capture>;

function glide(
  house: HTMLElement,
  move: NonNullable<Move>,
  to: View,
  { list, focus }: ReturnType<typeof windows>,
) {
  if (move.from === "street" || list === null || focus === undefined) return;
  const style = house.style;
  if (to === "door") style.setProperty("--list-bottom", `${move.bottom}px`);
  style.setProperty("--layout", move.layout);
  style.setProperty("--others", move.opacity);
  focus.toggleAttribute("data-chosen", true);
  const { x, y, width } = focus.getBoundingClientRect();
  if (width === 0) return;
  const origin = list.getBoundingClientRect();
  const align = (r: DOMRect) =>
    `translate(${r.x - x}px, ${r.y - y}px) scale(${r.width / width})`;
  style.setProperty("--origin", `${x - origin.x}px ${y - origin.y}px`);
  if (move.box !== undefined) style.setProperty("--start", align(move.box));
  if (typeof to === "number") style.setProperty("--end", align(origin));
}

/** Moves that have been drawn once. What comes later is late. */
const begun = new WeakSet<object>();
const Moving = createContext<Move>(undefined);

/** False while a part that came in the middle of a move has to wait for its end. */
export function useArrived() {
  const move = useContext(Moving);
  const [late, setLate] = useState(() => move !== undefined && begun.has(move));
  if (late && move === undefined) setLate(false);
  return !late;
}

function useMove(to: View) {
  const [house, setHouse] = useState<HTMLDivElement | null>(null);
  const [{ view, move }, setState] = useState<{ view: View; move?: Move }>({
    view: to,
  });
  if (view !== to)
    setState({ view: to, move: capture(house, view, to, move?.index) });
  useLayoutEffect(() => {
    if (house === null || move === undefined) return;
    begun.add(move);
    let replaced = false;
    const finish = () => {
      if (!replaced) setState({ view });
    };
    if (getComputedStyle(house).getPropertyValue("--time") === "")
      return finish();
    const next = windows(house, move.index);
    if (typeof move.from === "number" && !next.listed) return finish();
    glide(house, move, view, next);
    house.toggleAttribute("data-fade", true);
    const parts = house.querySelectorAll(
      ".mine, .words, .top, .people, .people h2, .away",
    );
    const moves = [...parts].flatMap((part) => part.getAnimations());
    void Promise.allSettled(moves.map((one) => one.finished)).then(finish);
    return () => {
      replaced = true;
      house.removeAttribute("data-fade");
      house.removeAttribute("style");
      next.focus?.removeAttribute("data-chosen");
    };
  }, [move, view, house]);
  return { setHouse, move };
}

export function House({
  place,
  paying,
  hideAmounts = false,
  people,
  children,
}: {
  place: Place;
  /** Index in the room's list, or -1 for someone who isn't in it. */
  paying?: number | undefined;
  hideAmounts?: boolean;
  people?: Parts;
  children: Parts;
}) {
  const ready = useRef(false);
  const view = place === "room" ? (paying ?? place) : place;
  const { setHouse, move } = useMove(view);
  useLayoutEffect(() => {
    ready.current = true;
  }, []);
  const list = view === "room" && people;
  const pictures =
    move?.from === "room" && move.files.length > 0
      ? move.files
      : place === "room" && (list == null || list === false)
        ? [windowAt(paying ?? 0)]
        : [];
  const classes = ["place", place, place === "room" ? "paper" : "wall"];
  if (typeof view === "number") classes.push("paying");
  if (move !== undefined) {
    const from = typeof move.from === "number" ? "paying" : move.from;
    classes.push("moving", `from-${from}`);
  }
  return (
    <HideAmounts value={hideAmounts}>
      <div ref={setHouse} className={classes.join(" ")}>
        <div className="scene" aria-hidden="true">
          <div className="wallpaper">
            <i />
          </div>
          <div className="door" />
          <div className="street">
            {["a", "b", "off", "you", "e", "c"].map((picture) => (
              <i key={picture} data-window={picture} />
            ))}
          </div>
        </div>
        <div className="scene near" aria-hidden="true">
          <div className="mine">
            <i className="frame" />
            <div className="pane">
              <i className="shell" />
              <div className="glass">
                <i className="light" />
                {["left", "right"].map((side) => (
                  <div key={side} className={side}>
                    <div className="half">
                      <i />
                      <i />
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <i className="bars" />
          </div>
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
        <Moving value={move}>{list}</Moving>
        {pictures.length > 0 && (
          <div className="away" inert aria-hidden="true">
            {pictures.map((file, i) => (
              <i key={i} data-window={file} />
            ))}
          </div>
        )}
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
