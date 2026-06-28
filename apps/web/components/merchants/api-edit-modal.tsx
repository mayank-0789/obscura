"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  useCreateMerchantApi,
  useUpdateMerchantApi,
  type MerchantApi,
} from "@/hooks/use-merchant-apis";
import { formatUsdg } from "@/lib/money-format";
import { Modal } from "@/components/ui/modal";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";

type Props = {
  mode: "create" | "edit";
  initial?: MerchantApi;
  open: boolean;
  onClose: () => void;
};

export function ApiEditModal({ mode, initial, open, onClose }: Props) {
  const createApi = useCreateMerchantApi();
  const updateApi = useUpdateMerchantApi();

  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [price, setPrice] = useState("");
  const [status, setStatus] = useState<"active" | "paused">("active");

  useEffect(() => {
    if (!open) return;
    if (mode === "edit" && initial) {
      setName(initial.name);
      setEndpoint(initial.endpoint);
      setPrice(initial.defaultPriceUsdg);
      setStatus(initial.status);
    } else {
      setName("");
      setEndpoint("");
      setPrice("10000");
      setStatus("active");
    }
  }, [open, mode, initial]);

  const isPending = createApi.isPending || updateApi.isPending;
  const priceEcho = isPricePositiveInt(price);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (mode === "create") {
        await createApi.mutateAsync({ name, endpoint, defaultPriceUsdg: price, status });
        toast.success("API registered");
      } else if (initial) {
        await updateApi.mutateAsync({
          id: initial.id,
          input: { name, endpoint, defaultPriceUsdg: price, status },
        });
        toast.success("API updated");
      }
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Please try again.";
      toast.error(mode === "create" ? "Could not register API" : "Could not update API", {
        description: msg,
      });
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={mode === "create" ? "Register a new API" : "Edit API"}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-[12px] leading-relaxed text-muted">
          Catalog entries power the friendly names on your dashboard. They don&apos;t
          change what your SDK charges — that stays in your code.
        </p>
        <Field
          label="Name"
          required
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="News articles"
          autoFocus
        />
        <Field
          label="Endpoint"
          required
          maxLength={400}
          value={endpoint}
          onChange={(e) => setEndpoint(e.target.value)}
          placeholder="/article/:id"
          helper="Path like /article/:id, or a full URL — we'll use the path."
        />
        <Field
          label="Default price (atomic USDC units)"
          inputMode="numeric"
          pattern="[0-9]+"
          required
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          placeholder="10000"
          helper={priceEcho ? `≈ $${formatUsdg(price)} per call` : "10000 = $0.01 · 1000000 = $1.00"}
        />
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-xs uppercase tracking-wider text-ink">Status</span>
          <div className="flex gap-2">
            <StatusChip label="Active" selected={status === "active"} onClick={() => setStatus("active")} />
            <StatusChip label="Paused" selected={status === "paused"} onClick={() => setStatus("paused")} />
          </div>
        </div>
        <div className="flex justify-end gap-3">
          <Button type="button" variant="surface" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="accent" size="sm" disabled={isPending}>
            {isPending ? "Saving…" : mode === "create" ? "Register API" : "Save changes"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function isPricePositiveInt(v: string): boolean {
  if (!/^\d+$/.test(v)) return false;
  try {
    return BigInt(v) > 0n;
  } catch {
    return false;
  }
}

function StatusChip({
  label,
  selected,
  onClick,
}: {
  label: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={cn(
        "brut-border-thin px-3 py-1.5 font-mono text-[11px] uppercase tracking-wider outline-none focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-accent",
        selected ? "bg-ink text-surface" : "bg-surface text-ink hover:bg-ink/5",
      )}
    >
      {label}
    </button>
  );
}
