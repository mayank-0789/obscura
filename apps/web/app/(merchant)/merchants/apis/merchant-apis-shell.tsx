"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ApiEditModal } from "@/components/merchants/api-edit-modal";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useDeleteMerchantApi,
  useMerchantApis,
  useUpdateMerchantApi,
  type MerchantApi,
} from "@/hooks/use-merchant-apis";
import { formatUsdg } from "@/lib/money-format";

export function MerchantApisShell() {
  const apis = useMerchantApis();
  const deleteApi = useDeleteMerchantApi();
  const updateApi = useUpdateMerchantApi();
  const [mode, setMode] = useState<"create" | "edit" | null>(null);
  const [editing, setEditing] = useState<MerchantApi | null>(null);
  const [toDelete, setToDelete] = useState<MerchantApi | null>(null);

  const close = () => {
    setMode(null);
    setEditing(null);
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await deleteApi.mutateAsync(toDelete.id);
      toast.success("API deleted");
    } catch {
      toast.error("Could not delete", { description: "Please try again." });
    } finally {
      setToDelete(null);
    }
  };

  const toggleStatus = (api: MerchantApi) => {
    const next = api.status === "active" ? "paused" : "active";
    updateApi.mutate(
      { id: api.id, input: { status: next } },
      { onError: (err) => toast.error(err.message) },
    );
  };

  const list = apis.data?.apis ?? [];

  return (
    <>
      <div className="mx-auto max-w-[960px] px-4 py-6 sm:px-6 sm:py-8 md:px-8 md:py-10">
        <div className="mb-6 flex flex-col items-start justify-between gap-4 border-b-[3px] border-ink pb-6 sm:flex-row">
          <div>
            <h1 className="font-display text-[clamp(24px,5vw,36px)] uppercase leading-none tracking-tight text-ink">
              APIs
            </h1>
            <p className="mt-2 max-w-[560px] text-[13px] leading-relaxed text-muted">
              Register each paid route you sell — for friendly names in your
              dashboard and analytics.
            </p>
          </div>
          <Button variant="accent" onClick={() => { setEditing(null); setMode("create"); }}>
            + New API
          </Button>
        </div>

        <div className="mb-8 bg-hazard p-4 brut-border-thin">
          <p className="text-[13px] leading-relaxed text-ink">
            <span className="font-display uppercase">Not enforced at runtime.</span>{" "}
            Obscura never sits between your server and a caller, so the amount that
            actually gets charged is the one you pass to{" "}
            <code className="font-mono">pay.charge()</code>. What you set here
            generates the integration code on your dashboard — copy it across and
            the two stay in step.
          </p>
        </div>

        {apis.isLoading ? (
          <div className="flex flex-col gap-3">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-20 brut-border" />
            ))}
          </div>
        ) : list.length === 0 ? (
          <EmptyState
            title="No APIs registered yet"
            description="Add your first paid route to give it a friendly name."
            action={
              <Button variant="accent" onClick={() => { setEditing(null); setMode("create"); }}>
                + New API
              </Button>
            }
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {list.map((api) => (
              <li key={api.id}>
                <ApiRow
                  api={api}
                  onEdit={() => { setEditing(api); setMode("edit"); }}
                  onDelete={() => setToDelete(api)}
                  onToggle={() => toggleStatus(api)}
                  busy={updateApi.isPending || deleteApi.isPending}
                />
              </li>
            ))}
          </ul>
        )}
      </div>

      <ApiEditModal
        mode={mode ?? "create"}
        initial={editing ?? undefined}
        open={mode !== null}
        onClose={close}
      />

      <ConfirmDialog
        open={!!toDelete}
        title="Delete API"
        body={`Delete "${toDelete?.name ?? ""}"? This removes the catalog entry only — past payments stay recorded in your ledger.`}
        destructive
        confirmLabel="Delete"
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </>
  );
}

function ApiRow({
  api,
  onEdit,
  onDelete,
  onToggle,
  busy,
}: {
  api: MerchantApi;
  onEdit: () => void;
  onDelete: () => void;
  onToggle: () => void;
  busy: boolean;
}) {
  return (
    <Card className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:gap-5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2.5">
          <Badge status={api.status === "active" ? "active" : "paused"}>{api.status}</Badge>
          <span className="truncate text-[13px] font-medium text-ink">{api.name}</span>
        </div>
        <p className="mt-1 truncate font-mono text-[11px] text-muted">{api.endpoint}</p>
      </div>
      <div className="shrink-0 text-right">
        <div className="font-mono text-[13px] tabular-nums text-ink">
          ${formatUsdg(api.defaultPriceUsdg)}
        </div>
        <div className="font-mono text-[10px] uppercase tracking-wider text-muted">per call</div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button variant="surface" size="sm" onClick={onToggle} disabled={busy}>
          {api.status === "active" ? "Pause" : "Activate"}
        </Button>
        <Button variant="surface" size="sm" onClick={onEdit}>
          Edit
        </Button>
        <Button variant="ghost" size="sm" onClick={onDelete} disabled={busy}>
          Delete
        </Button>
      </div>
    </Card>
  );
}
