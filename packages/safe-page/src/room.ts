import { openBox } from "./box.ts";
import { type WalletState, watchWallets } from "./wallet.ts";

type Refusal = "declined" | "failed" | "not-yours" | "busy";
type Own =
  | { step: "signing" | "opening"; wallet: string }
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
  const trying = () => own?.step === "signing" || own?.step === "opening";
  const wallets = watchWallets(() => (release === undefined ? show() : lock()));
  const state = (): RoomState => own ?? wallets.state();

  function show(next?: Own) {
    if (own?.step === "locked") return;
    own = next;
    if (!trying() && next?.step !== "open") {
      attempt?.abort();
      release?.();
      release = undefined;
    }
    for (const listener of listeners) listener();
  }

  function lock() {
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
        signal.throwIfAborted();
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
      wallets.check();
      signal.throwIfAborted();
    };
    const refuse = (how: Refusal) => {
      if (!signal.aborted) show({ ...now, step: "shut", how });
    };
    show({ step: "signing", wallet: now.wallet });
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
      const answered = moment();
      signal.throwIfAborted();
      show({ step: "opening", wallet: now.wallet });
      check();
      const limit = () => AbortSignal.any([signal, AbortSignal.timeout(3000)]);
      tabs.postMessage("open");
      await take(limit());
      check();
      const disk = limit();
      const stopped = Promise.withResolvers<never>();
      disk.addEventListener("abort", stopped.reject);
      const wait = <T>(work: Promise<T>) =>
        Promise.race([work, stopped.promise]);
      let before: Date | "nothing" | "trouble";
      try {
        const box = await wait(openBox(answer, signal));
        check();
        const opened = await wait(box.read("opened"));
        before = typeof opened === "number" ? new Date(opened) : "nothing";
        check();
        await wait(box.write("opened", Date.now()));
      } catch {
        before = "trouble";
      }
      check();
      seen = answered;
      show({ step: "open", before, closing: false });
      checkTime();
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
  const tick = () => {
    wallets.check();
    checkTime();
  };
  addEventListener("focus", tick);
  document.addEventListener("visibilitychange", tick);
  setInterval(tick, 1000);
  for (const kind of ["keydown", "pointerdown", "pointermove", "wheel"])
    addEventListener(kind, (event) => {
      if (event.isTrusted) activity(false);
    });
  return {
    state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    choose: wallets.choose,
    open: () => void open(),
    cancel: () => (trying() ? show() : wallets.cancel()),
    lock,
    stay: () => activity(true),
  };
}
