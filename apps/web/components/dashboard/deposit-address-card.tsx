"use client";

import { QRCodeSVG } from "qrcode.react";
import { Card } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";

export function DepositAddressCard({ address }: { address: string }) {
  return (
    <Card className="flex flex-col gap-5 p-5 sm:flex-row sm:items-center sm:gap-6">
      <div className="shrink-0 self-start bg-surface p-2 brut-border-thin">
        <QRCodeSVG value={address} size={116} fgColor="#0B0B0B" bgColor="#FFFFFF" level="M" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="font-mono text-[11px] uppercase tracking-wider text-muted">
          Send USDC on Solana to
        </p>
        <p className="mt-2 break-all font-mono text-[13px] leading-relaxed text-ink">
          {address}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <CopyButton value={address} label="Copy address" />
          <span className="font-mono text-[11px] text-muted">
            Balance updates automatically after deposit
          </span>
        </div>
      </div>
    </Card>
  );
}
