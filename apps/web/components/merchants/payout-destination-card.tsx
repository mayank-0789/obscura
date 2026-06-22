"use client";

import { useState } from "react";
import { toast } from "sonner";
import { SectionMarker } from "@/components/ui/section-marker";
import { useUpdatePayoutWallet } from "@/hooks/use-merchant-cashout";

export function PayoutDestinationCard({
  payoutWallet,
}: {
  payoutWallet: string | null;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const update = useUpdatePayoutWallet();

  const startEdit = () => {
    setValue(payoutWallet ?? "");
    setEditing(true);
  };

  const save = () => {
    const next = value.trim();
    if (!next) return;
    update.mutate(next, {
      onSuccess: () => {
        toast.success("Payout wallet updated");
        setEditing(false);
      },
      onError: (err) => toast.error(err.message),
    });
  };

  return (
    <section aria-labelledby="payout-destination-heading">
      <div className="flex items-center justify-between">
        <div id="payout-destination-heading">
          <SectionMarker index="01" label="Payout wallet" />
        </div>
        {!editing && (
          <button
            type="button"
            onClick={startEdit}
            className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#888] transition hover:text-[#f5f5f5] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#e63946]"
          >
            {payoutWallet ? "change" : "set wallet"}
          </button>
        )}
      </div>

      <div
        className="mt-6 px-1 py-6"
        style={{ borderTop: "1px solid #f5f5f5", borderBottom: "1px solid #1f1f1f" }}
      >
        {editing ? (
          <div className="space-y-3">
            <input
              type="text"
              spellCheck={false}
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="Solana wallet address (base58)"
              className="w-full border bg-transparent px-3 py-2.5 font-mono text-[13px] text-[#f5f5f5] outline-none placeholder:text-[#5a5a5a] focus:border-[#e63946]"
              style={{ borderColor: "#1f1f1f" }}
            />
            <div className="flex items-center gap-4 font-mono text-[11px] uppercase tracking-[0.18em]">
              <button
                type="button"
                onClick={save}
                disabled={update.isPending || !value.trim()}
                className="border-b pb-1 transition disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#e63946]"
                style={{ borderColor: "#e63946", color: "#e63946" }}
              >
                {update.isPending ? "saving…" : "save"}
              </button>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="border-b border-[#888] pb-1 text-[#888] transition hover:text-[#f5f5f5]"
              >
                cancel
              </button>
            </div>
            <p className="text-[12px] leading-[1.55] text-[#888]">
              Cash-outs are withdrawn to this address. It defaults to the wallet
              you signed in with — change it only if you want funds elsewhere.
            </p>
          </div>
        ) : payoutWallet ? (
          <p
            className="break-all font-mono text-[14px] text-[#f5f5f5] sm:truncate sm:text-[16px]"
            title={payoutWallet}
            style={{ letterSpacing: "-0.005em" }}
          >
            {payoutWallet}
          </p>
        ) : (
          <p className="text-[13px] text-[#888]">
            No payout wallet on file. Set one before cashing out.
          </p>
        )}
      </div>
    </section>
  );
}
