"use client";

import { useState } from "react";
import { toast } from "sonner";
import { RevealMerchantKeyCard } from "@/components/merchants/reveal-merchant-key-card";
import { TakeCustodyCard } from "@/components/merchants/take-custody-card";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useCreateMerchantKey,
  useMerchantKeys,
  useRevokeMerchantKey,
  type CreatedMerchantKey,
  type MerchantApiKey,
} from "@/hooks/use-merchant-keys";

export function MerchantSettingsShell({
  consentMessage,
}: {
  /** null when the custody feature flag is off — the card is then not rendered. */
  consentMessage: string | null;
}) {
  const keys = useMerchantKeys();
  const createKey = useCreateMerchantKey();
  const revokeKey = useRevokeMerchantKey();
  const [label, setLabel] = useState("");
  const [revealed, setRevealed] = useState<CreatedMerchantKey | null>(null);
  const [toRevoke, setToRevoke] = useState<MerchantApiKey | null>(null);

  const onCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const result = await createKey.mutateAsync({ label: label.trim() || undefined });
      setRevealed(result);
      setLabel("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown";
      toast.error("Could not create key", {
        description:
          msg === "rate_limited"
            ? "You're creating keys too quickly — wait a minute."
            : msg === "forbidden"
              ? "API keys can only be created from the browser session."
              : msg === "bad_request"
                ? "Hit the active-key cap (max 20). Revoke one first."
                : "Please try again.",
      });
    }
  };

  const confirmRevoke = async () => {
    if (!toRevoke) return;
    try {
      await revokeKey.mutateAsync(toRevoke.id);
      toast.success("Key revoked");
    } catch {
      toast.error("Could not revoke key", { description: "Please try again." });
    } finally {
      setToRevoke(null);
    }
  };

  const list = keys.data?.keys ?? [];

  return (
    <>
      <div className="mx-auto max-w-[720px] px-4 py-6 sm:px-6 sm:py-8 md:px-8 md:py-10">
        <div className="mb-8 border-b-[3px] border-ink pb-6">
          <h1 className="font-display text-[clamp(24px,5vw,36px)] uppercase leading-none tracking-tight text-ink">
            Settings
          </h1>
          <p className="mt-2 text-[13px] text-muted">
            API keys for programmatic access to your merchant data — for scripts,
            CI, or webhook subscribers.
          </p>
        </div>

        {revealed ? (
          <div className="mb-8">
            <RevealMerchantKeyCard
              label={revealed.key.label}
              plaintext={revealed.plaintext}
              onDismiss={() => setRevealed(null)}
            />
          </div>
        ) : null}

        <Card className="p-5">
          <h2 className="font-mono text-[10px] uppercase tracking-wider text-muted">
            Create a new key
          </h2>
          <form onSubmit={onCreate} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
            <Field
              className="flex-1"
              label="Label (optional)"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              maxLength={80}
              placeholder="e.g. CI bot · analytics script"
            />
            <Button type="submit" variant="accent" disabled={createKey.isPending}>
              {createKey.isPending ? "Creating…" : "Generate key"}
            </Button>
          </form>
        </Card>

        <Card className="mt-8">
          <header className="border-b-[3px] border-ink px-5 py-3.5">
            <h2 className="font-mono text-[10px] uppercase tracking-wider text-muted">
              Active keys
            </h2>
          </header>
          {keys.isLoading ? (
            <div className="p-5">
              <Skeleton className="h-10 brut-border-thin" />
            </div>
          ) : list.length === 0 ? (
            <p className="px-5 py-10 text-center text-[13px] text-muted">
              No keys yet. Generate one above to get programmatic access.
            </p>
          ) : (
            <ul>
              {list.map((k, i) => (
                <li key={k.id} className={i === list.length - 1 ? "" : "border-b-[2px] border-ink"}>
                  <KeyRow k={k} onRevoke={() => setToRevoke(k)} revoking={revokeKey.isPending} />
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* v2 Stage 3 step 2 — read-only, flag-gated. consentMessage is null when
            NEXT_PUBLIC_FEATURE_MERCHANT_CUSTODY is off, so nothing renders in production. */}
        {consentMessage ? <TakeCustodyCard consentMessage={consentMessage} /> : null}
      </div>

      <ConfirmDialog
        open={!!toRevoke}
        title="Revoke key"
        body={`Revoke "${toRevoke?.label ?? "Unlabelled key"}"? Any scripts using it will start failing immediately.`}
        destructive
        confirmLabel="Revoke"
        onConfirm={confirmRevoke}
        onCancel={() => setToRevoke(null)}
      />
    </>
  );
}

function KeyRow({
  k,
  onRevoke,
  revoking,
}: {
  k: MerchantApiKey;
  onRevoke: () => void;
  revoking: boolean;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-4 sm:gap-4 sm:px-5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] text-ink">
          {k.label ?? <span className="text-muted">Unlabelled key</span>}
        </p>
        <p className="mt-0.5 font-mono text-[11px] text-muted">
          Created {formatDate(k.createdAt)} · Last used{" "}
          {k.lastUsedAt ? formatDate(k.lastUsedAt) : "never"}
        </p>
      </div>
      <Button variant="ghost" size="sm" onClick={onRevoke} disabled={revoking}>
        Revoke
      </Button>
    </div>
  );
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}
