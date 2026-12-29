import { openBox } from "./box.ts";
import { type WalletState, watchWallets } from "./wallet.ts";

type Refusal = "declined" | "failed" | "not-yours" | "busy";
type Own =
  | { step: "signing"; wallet: string }
  | { step: "shut"; wallet: string; address: string; how: Refusal }
  | { step: "open"; before: Date | "nothing" | "trouble"; closing: boolean }
  | { step: "locked" };
export type RoomState = WalletState | Own;

const minute = 60_000;
const moment = () => ({ date: Date.now(), clock: performance.now() });

export function watchRoom() {
  const listeners = new Set<() => void>();
  const tabs = new BroadcastChannel("room");
  let own: Own | undefined;
  let seen = moment();
  let away = 0;
  let attempt: AbortController | undefined;
  let release: (() => void) | undefined;
  const wallets = watchWallets(() => (release === undefined ? show() : lock()));
  const state = (): RoomState => own ?? wallets.state();

  function show(next?: Own) {
    if (own?.step === "locked") return;
    own = next;
    if (next?.step !== "signing" && next?.step !== "open") {
      attempt?.abort();
      attempt = undefined;
      release?.();
      release = undefined;
    }
    for (const listener of listeners) listener();
  }

  function lock() {
    if (own?.step === "locked") return;
    show({ step: "locked" });
    location.reload();
  }

  function checkTime() {
    if (own?.step !== "open") return;
    const now = moment();
    away += Math.max(0, now.date - seen.date, now.clock - seen.clock);
    seen = now;
    if (away >= 15 * minute) lock();
    else if (away >= 14 * minute && !own.closing)
      show({ ...own, closing: true });
  }

  function activity(stay: boolean) {
    checkTime();
    if (own?.step !== "open" || (own.closing && !stay)) return;
    away = 0;
    if (own.closing) show({ ...own, closing: false });
  }

  function take(signal: AbortSignal) {
    const granted = Promise.withResolvers<void>();
    navigator.locks
      .request("room", { signal }, () => {
        const held = Promise.withResolvers<void>();
        release = held.resolve;
        granted.resolve();
        return held.promise;
      })
      .catch(granted.reject);
    return granted.promise;
  }

  async function open() {
    const now = state();
    if (now.step !== "connected" && now.step !== "shut") return;
    attempt = new AbortController();
    const { signal } = attempt;
    const check = () => {
      if (!signal.aborted) wallets.check();
      signal.throwIfAborted();
    };
    const refuse = (how: Refusal) => {
      if (!signal.aborted) wallets.check();
      if (!signal.aborted) show({ ...now, step: "shut", how });
    };
    show({ step: "signing", wallet: now.wallet });
    if (signal.aborted) return;
    const answer = await wallets.sign(
      new TextEncoder().encode(
        `Obscura test room\n\nSigning this opens your test room. It moves no money.\n\nOnly sign it on ${location.origin}`,
      ),
    );
    if (typeof answer === "string") {
      refuse(answer);
      return;
    }
    try {
      check();
      tabs.postMessage("open");
      await take(AbortSignal.any([signal, AbortSignal.timeout(3000)]));
      let before: Date | "nothing" | "trouble";
      try {
        check();
        const box = await openBox(answer);
        check();
        const opened = await box.read("opened");
        check();
        const date = typeof opened === "number" ? new Date(opened) : undefined;
        if (date?.getTime() !== opened) throw new TypeError("Invalid time");
        before = date ?? "nothing";
        check();
        await box.write("opened", Date.now());
      } catch {
        before = "trouble";
      }
      check();
      seen = moment();
      away = 0;
      show({ step: "open", before, closing: false });
    } catch {
      refuse("busy");
    } finally {
      answer.fill(0);
    }
  }

  tabs.addEventListener("message", () => {
    if (release !== undefined) lock();
  });
  const leave = () => (release === undefined ? wallets.cancel() : lock());
  addEventListener("pagehide", leave);
  document.addEventListener("freeze", leave);
  document.addEventListener("resume", () => {
    if (own?.step === "locked") location.reload();
  });
  addEventListener("focus", checkTime);
  document.addEventListener("visibilitychange", checkTime);
  for (const kind of ["keydown", "pointerdown", "pointermove", "wheel"])
    addEventListener(kind, () => activity(false));
  setInterval(() => {
    wallets.check();
    checkTime();
  }, 1000);
  return {
    state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    choose: wallets.choose,
    forget: wallets.cancel,
    open: () => void open(),
    cancel: () => {
      if (own?.step === "signing") show();
    },
    lock,
    stay: () => activity(true),
  };
}
