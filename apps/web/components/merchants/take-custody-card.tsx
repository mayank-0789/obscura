"use client";

import { useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  checkWalletForMigration,
  type WalletMigrationCheck,
} from "@/lib/umbra-wallet-identity";

/**
 * v2 Stage 3, step 2 — READ-ONLY.
 *
 * Shows a merchant the identity they WOULD take custody with, and tells them whether their
 * wallet is safe to do it with. It moves no funds, writes nothing to the database, and
 * changes no payment routing. Gated behind NEXT_PUBLIC_FEATURE_MERCHANT_CUSTODY.
 *
 * The consent message is passed in from the server (which asserts it matches the pinned
 * digest) rather than imported from the privacy SDK, because that package is 21MB and all
 * we need is a 1.7KB string. `checkWalletForMigration` re-verifies the digest here before
 * it will ask the user to sign anything.
 */
export function TakeCustodyCard({ consentMessage }: { consentMessage: string }) {
  const { publicKey, signMessage, connected } = useWallet();
  const { setVisible } = useWalletModal();
  const [result, setResult] = useState<WalletMigrationCheck | null>(null);
  const [checking, setChecking] = useState(false);

  const onCheck = async () => {
    if (!signMessage) {
      setResult({
        ok: false,
        reason: "signing_rejected",
        detail: "This wallet does not support message signing.",
      });
      return;
    }
    setChecking(true);
    try {
      setResult(
        await checkWalletForMigration({
          publicKeyBase58: publicKey?.toBase58(),
          consentMessage,
          signMessage,
        }),
      );
    } finally {
      setChecking(false);
    }
  };

  return (
    <Card className="mt-8 p-5">
      <h2 className="text-lg font-medium">Take custody of your earnings</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Today Obscura holds the key to your balance. Taking custody derives that key from
        your own wallet instead, so only you can spend it.
      </p>

      <div className="mt-4 rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
        <p className="font-medium">Two things to understand before you migrate</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
          <li>
            <strong>We can no longer recover your funds.</strong> If you lose access to this
            wallet, the balance is gone — not by policy, but because nobody else can derive
            the key.
          </li>
          <li>
            The wallet you choose becomes your public payment address, visible to every
            agent that pays you. Consider using a wallet kept only for receiving.
          </li>
        </ul>
      </div>

      <p className="mt-4 text-xs text-muted-foreground">
        This check is read-only. It signs a message twice to confirm your wallet is
        deterministic and shows the address you would receive at. Nothing moves.
      </p>

      <div className="mt-4 flex items-center gap-3">
        {connected ? (
          <Button onClick={onCheck} disabled={checking}>
            {checking ? "Checking wallet…" : "Check my wallet"}
          </Button>
        ) : (
          <Button onClick={() => setVisible(true)}>Connect a wallet</Button>
        )}
        {connected && publicKey ? (
          <span className="font-mono text-xs text-muted-foreground">
            {publicKey.toBase58().slice(0, 6)}…{publicKey.toBase58().slice(-6)}
          </span>
        ) : null}
      </div>

      {result?.ok ? (
        <div className="mt-4 rounded-md border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm">
          <p className="font-medium">This wallet can take custody.</p>
          <p className="mt-1 text-muted-foreground">
            Your payment address would be:
          </p>
          <p className="mt-1 break-all font-mono text-xs">{result.etaAddress}</p>
          <p className="mt-2 text-xs text-muted-foreground">
            Migration is not enabled yet — nothing has changed.
          </p>
        </div>
      ) : null}

      {result && !result.ok ? (
        <div className="mt-4 rounded-md border border-red-500/30 bg-red-500/5 p-3 text-sm">
          <p className="font-medium">
            {result.reason === "nondeterministic_wallet"
              ? "This wallet cannot be used"
              : result.reason === "consent_message_mismatch"
                ? "Cannot verify the signing message"
                : result.reason === "wallet_not_connected"
                  ? "No wallet connected"
                  : "Signature not completed"}
          </p>
          <p className="mt-1 text-muted-foreground">{result.detail}</p>
        </div>
      ) : null}
    </Card>
  );
}
