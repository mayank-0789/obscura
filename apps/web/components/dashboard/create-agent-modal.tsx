"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { useCreateAgent } from "@/hooks/use-create-agent";
import type { CreateAgentResult } from "@/hooks/use-create-agent";
import { describeError } from "@/lib/error-messages";
import { env } from "@/lib/env";
import { STABLECOIN_TICKER } from "@/lib/money-format";
import { UnauthorizedError } from "@/hooks/use-authed-fetch";
import { Modal } from "@/components/ui/modal";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";

type Props = {
  open: boolean;
  onClose: () => void;
  onCreated: (result: CreateAgentResult) => void;
};

const PRESETS = [10, 50, 100, 500];

const IS_DEVNET = env.NEXT_PUBLIC_SOLANA_CLUSTER === "devnet";

export function CreateAgentModal({ open, onClose, onCreated }: Props) {
  const [name, setName] = useState("");
  const [cap, setCap] = useState<number | "">("");
  const [touched, setTouched] = useState(false);
  const createAgent = useCreateAgent();

  useEffect(() => {
    if (!open) return;
    setName("");
    setCap("");
    setTouched(false);
  }, [open]);

  const capValid = typeof cap === "number" && cap > 0;
  const canSubmit = name.trim().length > 0 && capValid && !createAgent.isPending;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!canSubmit) return;
    try {
      const result = await createAgent.mutateAsync({
        name: name.trim(),
        monthlyCapUsdc: cap as number,
      });
      onCreated(result);
    } catch (err) {
      if (err instanceof UnauthorizedError) return;
      toast.error("Couldn't create agent", {
        description: describeError(err instanceof Error ? err.message : undefined),
      });
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !createAgent.isPending && onClose()}
      title="New agent"
    >
      <form onSubmit={submit} className="flex flex-col gap-5">
        <Field
          label="Name"
          placeholder="Trading bot"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          disabled={createAgent.isPending}
          helper="Shown in your dashboard."
          autoFocus
        />

        <div className="flex flex-col gap-2">
          <Field
            label={`Monthly spend cap (${STABLECOIN_TICKER})`}
            type="number"
            inputMode="decimal"
            min={1}
            max={1_000_000}
            placeholder="100"
            value={cap}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "") return setCap("");
              const n = Number(v);
              setCap(Number.isFinite(n) ? n : "");
            }}
            disabled={createAgent.isPending}
            error={touched && !capValid ? "Enter a cap greater than 0" : undefined}
            helper={
              touched && !capValid
                ? undefined
                : "Hard monthly limit, enforced at sign time."
            }
          />
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setCap(p)}
                disabled={createAgent.isPending}
                className={cn(
                  "inline-flex items-center gap-1 brut-border-thin px-2.5 py-1 font-mono text-[11px] uppercase tabular-nums outline-none focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-accent disabled:opacity-50",
                  cap === p ? "bg-ink text-surface" : "bg-surface text-ink hover:bg-ink/5",
                )}
              >
                ${p.toLocaleString("en-US")}
                {p === 100 ? <span className="text-signal">· rec</span> : null}
              </button>
            ))}
          </div>
          <p className="text-[12px] leading-relaxed text-muted">
            At the cap, payments are rejected with a 402 until next cycle.{" "}
            <Link
              href="/docs/concepts/spend-caps"
              target="_blank"
              rel="noopener noreferrer"
              className="text-ink underline hover:text-accent"
            >
              Learn more
            </Link>
          </p>
        </div>

        {IS_DEVNET ? (
          <div className="flex items-start gap-2.5 brut-border-thin bg-paper px-3 py-2.5">
            <span
              className="mt-0.5 h-3 w-3 shrink-0 bg-hazard"
              aria-hidden="true"
            />
            <p className="font-mono text-[11px] leading-relaxed text-ink">
              Devnet — we&apos;ll fund this agent with test {STABLECOIN_TICKER}{" "}
              so you can try it right away. Not real money.
            </p>
          </div>
        ) : null}

        <div className="flex justify-end gap-3">
          <Button
            type="button"
            variant="surface"
            size="sm"
            onClick={onClose}
            disabled={createAgent.isPending}
          >
            Cancel
          </Button>
          <Button type="submit" variant="accent" size="sm" disabled={!canSubmit}>
            {createAgent.isPending ? "Creating…" : "Create agent"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
