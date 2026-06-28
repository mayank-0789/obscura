"use client";

import { useState } from "react";
import { toast } from "sonner";
import { SectionMarker } from "@/components/ui/section-marker";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useUpdatePayoutWallet } from "@/hooks/use-merchant-cashout";

const isValidSolanaAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

export function PayoutDestinationCard({ payoutWallet }: { payoutWallet: string | null }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const update = useUpdatePayoutWallet();

  const trimmed = value.trim();
  const valid = isValidSolanaAddress(trimmed);

  const startEdit = () => {
    setValue(payoutWallet ?? "");
    setEditing(true);
  };

  const doSave = () => {
    update.mutate(trimmed, {
      onSuccess: () => {
        toast.success("Payout wallet updated");
        setEditing(false);
        setConfirmOpen(false);
      },
      onError: (err) => {
        toast.error(err.message);
        setConfirmOpen(false);
      },
    });
  };

  return (
    <section aria-labelledby="payout-destination-heading">
      <div className="flex items-center justify-between">
        <div id="payout-destination-heading">
          <SectionMarker index="01" label="Payout wallet" />
        </div>
        {!editing ? (
          <Button variant="ghost" size="sm" onClick={startEdit}>
            {payoutWallet ? "Change" : "Set wallet"}
          </Button>
        ) : null}
      </div>

      <Card className="mt-6 p-5">
        {editing ? (
          <div className="flex flex-col gap-3">
            <Field
              label="Solana wallet address"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="base58 address"
              spellCheck={false}
              autoComplete="off"
              error={trimmed !== "" && !valid ? "Not a valid Solana address" : undefined}
              helper="Cash-outs are withdrawn here. Defaults to your sign-in wallet."
            />
            <div className="flex gap-3">
              <Button
                size="sm"
                variant="ink"
                onClick={() => valid && setConfirmOpen(true)}
                disabled={!valid || update.isPending}
              >
                Save
              </Button>
              <Button size="sm" variant="surface" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : payoutWallet ? (
          <p className="break-all font-mono text-[14px] text-ink sm:text-[15px]" title={payoutWallet}>
            {payoutWallet}
          </p>
        ) : (
          <p className="text-[13px] text-muted">
            No payout wallet on file. Set one before cashing out.
          </p>
        )}
      </Card>

      <ConfirmDialog
        open={confirmOpen}
        title="Set payout wallet"
        body={`Cash-outs will be sent to ${trimmed}. Double-check it — funds sent to the wrong address can't be recovered.`}
        confirmLabel={update.isPending ? "Saving…" : "Confirm"}
        onConfirm={doSave}
        onCancel={() => setConfirmOpen(false)}
      />
    </section>
  );
}
