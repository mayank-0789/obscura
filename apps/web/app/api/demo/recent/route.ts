import { and, desc, eq, isNull } from "drizzle-orm";
import {
  db,
  agents,
  agentApiKeys,
  transactions,
  type Transaction,
} from "@/lib/db";
import { hashAgentApiKey } from "@/lib/agent-keys";
import { env } from "@/lib/env";
import { clientIp } from "@/lib/client-ip";
import {
  DEMO_RUNS_TOPIC,
  eventBroker,
  type DemoRunEvent,
} from "@/lib/event-broker";

// World-readable by design: response only exposes publicly visible chain data.

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HISTORY_LIMIT = 10;
const HEARTBEAT_INTERVAL_MS = 25_000;

// SSE connection caps (#117/#118). Per-instance (matches the in-process broker —
// multi-instance fan-out is deferred past beta): a public, unauthenticated stream
// otherwise has no ceiling on open connections.
const MAX_GLOBAL_CONNECTIONS = 200;
const MAX_CONNECTIONS_PER_IP = 3;
let globalConnectionCount = 0;
const perIpConnectionCounts = new Map<string, number>();

export async function GET(req: Request) {
  if (!env.DEMO_AGENT_API_KEY) {
    return new Response(
      JSON.stringify({ error: "demo_disabled", message: "Demo not configured." }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    );
  }

  const ip = clientIp(
    req.headers.get("x-forwarded-for"),
    req.headers.get("x-real-ip"),
  );
  const ipCount = perIpConnectionCounts.get(ip) ?? 0;
  if (
    globalConnectionCount >= MAX_GLOBAL_CONNECTIONS ||
    ipCount >= MAX_CONNECTIONS_PER_IP
  ) {
    return new Response(
      JSON.stringify({
        error: "rate_limited",
        message: "Too many open demo streams. Close other tabs and retry.",
      }),
      { status: 429, headers: { "Content-Type": "application/json" } },
    );
  }
  // Reserve synchronously (no await between the check and the increment) so two
  // concurrent opens can't both slip past the cap. release() is idempotent.
  globalConnectionCount += 1;
  perIpConnectionCounts.set(ip, ipCount + 1);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    globalConnectionCount = Math.max(0, globalConnectionCount - 1);
    const n = (perIpConnectionCounts.get(ip) ?? 1) - 1;
    if (n <= 0) perIpConnectionCounts.delete(ip);
    else perIpConnectionCounts.set(ip, n);
  };

  let history: DemoRunEvent[];
  try {
    const demoAgentId = await resolveDemoAgentId(env.DEMO_AGENT_API_KEY);
    // Stale/unmatched key → still open the stream so live publishes work even with empty hydration.
    history = demoAgentId ? await loadHistory(demoAgentId) : [];
  } catch (err) {
    release();
    throw err;
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let unsubscribe: (() => void) | null = null;
      let heartbeat: ReturnType<typeof setInterval> | null = null;

      const close = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        if (unsubscribe) unsubscribe();
        release();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      // controller.enqueue can throw post-disconnect without firing abort; close to avoid leaks.
      const safeEnqueue = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          close();
        }
      };

      safeEnqueue(`: connected\n\n`);

      // Reverse to oldest-first so the client's prepend-on-receive lands newest-at-top.
      for (const evt of [...history].reverse()) {
        safeEnqueue(`event: demo_run\ndata: ${JSON.stringify(evt)}\n\n`);
      }

      unsubscribe = eventBroker.subscribe(DEMO_RUNS_TOPIC, (event) => {
        if (event.kind !== "demo_run") return;
        safeEnqueue(`event: demo_run\ndata: ${JSON.stringify(event)}\n\n`);
      });

      heartbeat = setInterval(() => {
        safeEnqueue(`: heartbeat\n\n`);
      }, HEARTBEAT_INTERVAL_MS);

      req.signal.addEventListener("abort", close, { once: true });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

async function resolveDemoAgentId(apiKey: string): Promise<string | null> {
  const keyHash = hashAgentApiKey(apiKey);
  const rows = await db
    .select({ id: agents.id })
    .from(agentApiKeys)
    .innerJoin(agents, eq(agents.id, agentApiKeys.agentId))
    .where(
      and(eq(agentApiKeys.keyHash, keyHash), isNull(agentApiKeys.revokedAt)),
    )
    .limit(1);
  return rows[0]?.id ?? null;
}

async function loadHistory(agentId: string): Promise<DemoRunEvent[]> {
  const rows: Transaction[] = await db
    .select()
    .from(transactions)
    .where(and(eq(transactions.agentId, agentId), eq(transactions.kind, "spend")))
    .orderBy(desc(transactions.createdAt))
    .limit(HISTORY_LIMIT);

  // Endpoint isn't persisted; reconstruct from price tier and fall back to merchantHost.
  return rows.map((row) => ({
    kind: "demo_run" as const,
    endpoint: endpointFromAmount(row.amountUsdg) ?? row.merchantHost ?? "?",
    amountUsdg: row.amountUsdg.toString(),
    queueSignature: row.queueSignature ?? "",
    callbackSignature: row.callbackSignature ?? null,
    ipShort: "—",
    createdAt: row.createdAt.toISOString(),
  }));
}

function endpointFromAmount(micros: bigint): string | null {
  if (micros === 5_000n) return "/headlines";
  if (micros === 10_000n) return "/article/47";
  if (micros === 15_000n) return "/digest";
  return null;
}
