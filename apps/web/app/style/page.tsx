"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge, type BadgeStatus } from "@/components/ui/badge";
import { Stamp } from "@/components/ui/stamp";
import { Field } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { CopyButton } from "@/components/ui/copy-button";
import { CodeBlock } from "@/components/ui/code-block";

const STATUSES: BadgeStatus[] = [
  "active",
  "paused",
  "cancelled",
  "pending",
  "confirmed",
  "failed",
  "uncertain",
];

const ROWS = [
  { id: "1", agent: "scout-01", spent: "$12.40", status: "confirmed" as BadgeStatus },
  { id: "2", agent: "scout-02", spent: "$0.00", status: "pending" as BadgeStatus },
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <h2 className="font-display text-xl uppercase tracking-wide">{title}</h2>
      <div className="flex flex-wrap items-start gap-4">{children}</div>
    </section>
  );
}

export default function StylePage() {
  const [page, setPage] = useState(1);
  const [modalOpen, setModalOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-12 px-6 py-12">
      <header className="flex items-center gap-4">
        <h1 className="font-display text-3xl uppercase tracking-wide">
          Design System
        </h1>
        <Stamp>Phase 0</Stamp>
      </header>

      <Section title="Buttons">
        <Button variant="accent">Hazard</Button>
        <Button variant="signal">Signal</Button>
        <Button variant="ink">Ink</Button>
        <Button variant="surface">Surface</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="ink" size="sm">
          Small
        </Button>
        <Button variant="ink" disabled>
          Disabled
        </Button>
        <Button as="a" href="#" variant="signal">
          Anchor
        </Button>
      </Section>

      <Section title="Badges">
        {STATUSES.map((s) => (
          <Badge key={s} status={s}>
            {s}
          </Badge>
        ))}
      </Section>

      <Section title="Card">
        <Card className="max-w-xs p-5">
          <p className="font-display text-lg uppercase">Card title</p>
          <p className="mt-2 text-sm text-muted">
            Surface fill, ink border, hard offset shadow.
          </p>
        </Card>
      </Section>

      <Section title="Inputs">
        <div className="flex w-full max-w-sm flex-col gap-4">
          <Field label="Wallet address" placeholder="So1111…" helper="Solana address" />
          <Field
            label="Amount"
            type="number"
            inputMode="decimal"
            error="Must be greater than 0"
          />
        </div>
      </Section>

      <Section title="Overlays">
        <Button onClick={() => setModalOpen(true)}>Open modal</Button>
        <Button variant="signal" onClick={() => setConfirmOpen(true)}>
          Delete (confirm)
        </Button>
        <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Modal">
          <p className="text-sm">Focus-trapped, Escape closes, backdrop closes.</p>
        </Modal>
        <ConfirmDialog
          open={confirmOpen}
          title="Delete API"
          body="This cannot be undone."
          destructive
          confirmLabel="Delete"
          onConfirm={() => setConfirmOpen(false)}
          onCancel={() => setConfirmOpen(false)}
        />
      </Section>

      <Section title="Data table + pagination">
        <div className="flex w-full flex-col gap-4">
          <DataTable
            rows={ROWS}
            getRowKey={(r) => r.id}
            columns={[
              { key: "agent", header: "Agent", render: (r) => r.agent },
              { key: "spent", header: "Spent", render: (r) => r.spent },
              {
                key: "status",
                header: "Status",
                render: (r) => <Badge status={r.status}>{r.status}</Badge>,
              },
            ]}
            renderCard={(r) => (
              <Card className="flex items-center justify-between p-4">
                <span className="font-mono text-sm">{r.agent}</span>
                <Badge status={r.status}>{r.status}</Badge>
              </Card>
            )}
          />
          <Pagination page={page} pageCount={5} onPage={setPage} />
        </div>
      </Section>

      <Section title="States">
        <div className="flex w-full flex-col gap-4">
          <Skeleton className="h-12 w-full brut-border-thin" />
          <EmptyState
            title="No agents yet"
            description="Create your first agent to start paying for API calls."
            action={<Button variant="accent">Create agent</Button>}
          />
          <ErrorState message="Could not load spends." onRetry={() => {}} />
          <CopyButton value="So1111111111111111111111111111111111111111" label="Copy address" />
          <CodeBlock label="install.sh" code={"pnpm add @obscura-app/sdk"} />
        </div>
      </Section>
    </main>
  );
}
