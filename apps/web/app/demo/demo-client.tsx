"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ConnectCta } from "@/components/marketing/connect-cta";
import { cn } from "@/components/ui/cn";

type DemoEndpoint = "/headlines" | "/article/47" | "/digest";

type Button2 = {
  endpoint: DemoEndpoint;
  label: string;
  price: string;
  blurb: string;
};

const BUTTONS: Button2[] = [
  { endpoint: "/headlines", label: "Buy headlines", price: "$0.005", blurb: "List of 8 article headlines." },
  { endpoint: "/article/47", label: "Read article", price: "$0.010", blurb: "Full body of one article." },
  { endpoint: "/digest", label: "Premium digest", price: "$0.015", blurb: "Editor-curated cross-article briefing." },
];

type LogEntry = {
  ts: string;
  phase: string;
  text: string;
  detail?: string | null;
  solscanUrl?: string | null;
};

type RecentRun = {
  endpoint: string;
  amountUsdg: string;
  queueSignature: string;
  callbackSignature: string | null;
  ipShort: string;
  createdAt: string;
};

export function DemoClient({ configured }: { configured: boolean }) {
  const [running, setRunning] = useState<DemoEndpoint | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [result, setResult] = useState<unknown>(null);
  const [recent, setRecent] = useState<RecentRun[]>([]);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!configured) return;
    const controller = new AbortController();
    void streamRecent(controller.signal, (run) => {
      setRecent((prev) => [run, ...prev.filter(notSameRun(run))].slice(0, 20));
    });
    return () => controller.abort();
  }, [configured]);

  const onClick = useCallback(
    async (endpoint: DemoEndpoint) => {
      if (running) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setRunning(endpoint);
      setLog([]);
      setResult(null);
      setError(null);

      try {
        await streamRun(endpoint, controller.signal, (step) => {
          if (step.phase === "done") setResult(step.resource);
          if (step.phase === "error") setError(step.text);
          setLog((prev) => [
            ...prev,
            {
              ts: nowHHMMSS(),
              phase: step.phase,
              text: step.text,
              detail: step.detail ?? null,
              solscanUrl: step.solscanUrl ?? null,
            },
          ]);
        });
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setError((err as Error).message ?? "Stream interrupted");
      } finally {
        setRunning(null);
      }
    },
    [running],
  );

  if (!configured) {
    return (
      <Card className="border-signal p-6">
        <p className="font-mono text-[10px] uppercase tracking-wider text-signal">
          Demo offline
        </p>
        <p className="mt-3 text-[14px] leading-relaxed text-muted">
          The operator hasn&apos;t configured the live demo on this deployment
          yet. Set DEMO_AGENT_API_KEY + DEMO_MERCHANT_URL and redeploy to enable
          it.
        </p>
      </Card>
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-px bg-ink brut-border sm:grid-cols-3">
          {BUTTONS.map((btn) => {
            const active = running === btn.endpoint;
            const dimmed = running !== null && !active;
            return (
              <button
                key={btn.endpoint}
                type="button"
                disabled={running !== null}
                onClick={() => onClick(btn.endpoint)}
                className={cn(
                  "group relative flex flex-col items-start gap-2 bg-paper px-5 py-6 text-left outline-none transition-colors focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-accent",
                  active ? "bg-surface" : "enabled:hover:bg-surface",
                  dimmed && "opacity-40",
                )}
              >
                {active ? (
                  <span aria-hidden className="absolute left-0 top-0 h-full w-[3px] bg-accent" />
                ) : null}
                <span className="flex w-full items-baseline justify-between gap-2">
                  <span className="text-[15px] font-medium text-ink">{btn.label}</span>
                  <span className="font-mono text-[11px] tabular-nums text-accent">{btn.price}</span>
                </span>
                <span className="text-[12.5px] leading-snug text-muted">{btn.blurb}</span>
                <span className="mt-1 font-mono text-[10px] uppercase tracking-wider text-muted">
                  GET {btn.endpoint}
                </span>
              </button>
            );
          })}
        </div>

        <LogConsole log={log} running={running} error={error} result={result} />

        {result !== null && !running ? (
          <div className="flex flex-wrap items-center gap-4">
            <ConnectCta size="sm" />
            <Button
              as="a"
              href="/docs/agents/quickstart"
              target="_blank"
              rel="noopener noreferrer"
              variant="ghost"
              size="sm"
            >
              Read the docs →
            </Button>
          </div>
        ) : null}
      </div>

      <SidePanel recent={recent} />
    </div>
  );
}

function LogConsole({
  log,
  running,
  error,
  result,
}: {
  log: LogEntry[];
  running: DemoEndpoint | null;
  error: string | null;
  result: unknown;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [log.length]);

  return (
    <div className="bg-ink brut-border">
      <div className="flex items-center justify-between border-b-[2px] border-paper/20 px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className={cn("h-2 w-2", running ? "bg-confidential" : "bg-paper/40")} />
          <span className="font-mono text-[10px] uppercase tracking-wider text-paper/60">
            {running ? `running ${running}` : "live log"}
          </span>
        </div>
        {log.length > 0 ? (
          <span className="font-mono text-[10px] tabular-nums text-paper/40">
            {log.length} step{log.length === 1 ? "" : "s"}
          </span>
        ) : null}
      </div>
      <div
        ref={scrollRef}
        className="max-h-[420px] min-h-[280px] overflow-y-auto px-4 py-4 font-mono text-[12.5px] leading-relaxed"
      >
        {log.length === 0 && !running ? (
          <p className="text-paper/40">
            Pick an endpoint above to trigger a real x402 payment. Each step
            appears here as it settles on-chain.
          </p>
        ) : null}
        {log.map((entry, i) => (
          <LogLine key={i} entry={entry} />
        ))}
        {running &&
        log.length > 0 &&
        log[log.length - 1]?.phase !== "done" &&
        log[log.length - 1]?.phase !== "error" ? (
          <p className="mt-2 flex items-center gap-2 text-paper/70">
            <span className="inline-block h-3 w-1.5 animate-pulse bg-confidential motion-reduce:animate-none" />
            working…
          </p>
        ) : null}
        {error ? (
          <p className="mt-3 border-2 border-signal px-3 py-2 text-signal">{error}</p>
        ) : null}
        {result !== null ? (
          <pre className="mt-4 overflow-x-auto border-2 border-paper/20 bg-paper/5 p-3 text-[11.5px] leading-relaxed text-paper/80">
{JSON.stringify(result, null, 2)}
          </pre>
        ) : null}
      </div>
    </div>
  );
}

function LogLine({ entry }: { entry: LogEntry }) {
  return (
    <div className="flex gap-3 py-0.5">
      <span className="shrink-0 text-paper/40">{entry.ts}</span>
      <div className="min-w-0 flex-1">
        <span className={phaseClass(entry.phase)}>
          <span className="text-paper/40">[{phaseLabel(entry.phase)}]</span> {entry.text}
        </span>
        {entry.detail ? <p className="mt-0.5 text-[11.5px] text-paper/50">{entry.detail}</p> : null}
        {entry.solscanUrl ? (
          <p className="mt-0.5">
            <a
              href={entry.solscanUrl}
              target="_blank"
              rel="noreferrer"
              className="text-confidential underline-offset-2 hover:underline"
            >
              View on Solscan ↗
            </a>
          </p>
        ) : null}
      </div>
    </div>
  );
}

function phaseClass(phase: string): string {
  if (phase === "done" || phase === "settled") return "text-confidential";
  if (phase === "error") return "text-signal";
  if (phase === "payment_required") return "text-paper";
  return "text-paper/70";
}

function phaseLabel(phase: string): string {
  const map: Record<string, string> = {
    payment_required: "402",
    signing: "sign",
    settled: "settled",
    done: "done",
    error: "error",
  };
  return map[phase] ?? phase;
}

function SidePanel({ recent }: { recent: RecentRun[] }) {
  return (
    <Card className="self-start">
      <div className="border-b-[3px] border-ink px-4 py-2.5">
        <p className="font-mono text-[10px] uppercase tracking-wider text-muted">
          Recent runs
        </p>
      </div>
      <div className="max-h-[640px] overflow-y-auto px-4 py-4">
        {recent.length === 0 ? (
          <p className="font-mono text-[11px] leading-snug text-muted">
            Nothing yet. Be the first to try it.
          </p>
        ) : (
          <ul className="space-y-3">
            {recent.map((run) => (
              <li key={runKey(run)} className="border-l-[2px] border-ink pl-3">
                <div className="flex items-baseline justify-between gap-3 font-mono text-[10px] tabular-nums text-muted">
                  <span>{formatTime(run.createdAt)}</span>
                  <span className="text-accent">${formatMicros(run.amountUsdg)}</span>
                </div>
                <div className="mt-1 font-mono text-[12px] text-ink">{run.endpoint}</div>
                <div className="mt-1 flex items-center gap-2 font-mono text-[10px] text-muted">
                  <span>{run.ipShort && run.ipShort !== "—" ? `IP …${run.ipShort}` : "from history"}</span>
                  {run.queueSignature ? (
                    <a
                      href={solscanUrl(run.callbackSignature ?? run.queueSignature)}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:text-accent"
                    >
                      tx ↗
                    </a>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

/* ─── streaming helpers ───────────────────────────────────────────── */

type AnyStep = {
  phase: string;
  text: string;
  detail?: string;
  solscanUrl?: string;
  resource?: unknown;
};

async function streamRun(
  endpoint: DemoEndpoint,
  signal: AbortSignal,
  onStep: (step: AnyStep) => void,
): Promise<void> {
  const res = await fetch("/api/demo/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint }),
    signal,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? `Demo run failed: ${res.status}`);
  }
  if (!res.body) throw new Error("no response body");
  await readSse(res.body, signal, (event, data) => {
    if (event === "demo_run") return;
    try {
      onStep(JSON.parse(data) as AnyStep);
    } catch {
      // ignore malformed frames
    }
  });
}

async function streamRecent(
  signal: AbortSignal,
  onRun: (run: RecentRun) => void,
): Promise<void> {
  while (!signal.aborted) {
    try {
      const res = await fetch("/api/demo/recent", { signal });
      if (res.status >= 400 && res.status < 500) return;
      if (!res.ok || !res.body) {
        await sleep(2_000);
        continue;
      }
      await readSse(res.body, signal, (event, data) => {
        if (event !== "demo_run") return;
        try {
          onRun(JSON.parse(data) as RecentRun);
        } catch {
          // ignore
        }
      });
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      await sleep(2_000);
    }
  }
}

async function readSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onEvent: (event: string, data: string) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent = "message";
  let currentData: string[] = [];
  const flush = () => {
    if (currentData.length === 0) {
      currentEvent = "message";
      return;
    }
    onEvent(currentEvent, currentData.join("\n"));
    currentEvent = "message";
    currentData = [];
  };
  while (!signal.aborted) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newlineIdx: number;
    while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newlineIdx).replace(/\r$/, "");
      buffer = buffer.slice(newlineIdx + 1);
      if (line === "") {
        flush();
        continue;
      }
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        currentData.push(line.slice(5).replace(/^ /, ""));
      }
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/* ─── formatters ────────────────────────────────────────────────── */

function nowHHMMSS(): string {
  return new Date().toTimeString().slice(0, 8);
}

function formatTime(iso: string): string {
  return new Date(iso).toTimeString().slice(0, 5);
}

function formatMicros(micros: string): string {
  try {
    const n = BigInt(micros);
    const whole = n / 1_000_000n;
    const frac = (n % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
    return frac ? `${whole}.${frac}` : `${whole}`;
  } catch {
    return micros;
  }
}

function solscanUrl(sig: string): string {
  const cluster = process.env.NEXT_PUBLIC_SOLANA_CLUSTER ?? "devnet";
  const base = `https://solscan.io/tx/${sig}`;
  return cluster === "devnet" ? `${base}?cluster=devnet` : base;
}

function runKey(run: RecentRun): string {
  return run.queueSignature || `${run.createdAt}:${run.endpoint}`;
}

function notSameRun(target: RecentRun): (other: RecentRun) => boolean {
  const key = runKey(target);
  return (other) => runKey(other) !== key;
}
