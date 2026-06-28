"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { toast } from "sonner";
import { useSession, useSiwsLogin } from "@/lib/session";
import { useSyncUser } from "@/hooks/use-sync-user";
import { useUser } from "@/hooks/use-user";
import { destinationForRole, type Role } from "@/lib/onboarding";
import { Button, type ButtonProps } from "@/components/ui/button";

type Variant = "haz" | "signal" | "ink" | "surface" | "ghost";

export function ConnectCta({
  variant = "haz",
  size = "md",
  className,
}: {
  variant?: Variant;
  size?: ButtonProps["size"];
  className?: string;
}) {
  const router = useRouter();
  const { status } = useSession();
  const { connected } = useWallet();
  const { setVisible } = useWalletModal();
  const login = useSiwsLogin();
  const { data: me, isFetched } = useUser();
  useSyncUser();
  const [pending, setPending] = useState(false);

  const authed = status === "authenticated";

  const onClick = async () => {
    if (pending || status === "loading") return;
    if (!authed) {
      if (!connected) {
        setVisible(true);
        return;
      }
      setPending(true);
      try {
        await login();
        router.push("/onboarding");
      } catch (err) {
        toast.error("Sign-in failed", {
          description: err instanceof Error ? err.message : undefined,
        });
      } finally {
        setPending(false);
      }
      return;
    }
    if (!isFetched) {
      setPending(true);
      setTimeout(() => setPending(false), 1500);
      return;
    }
    const role = me?.user.role as Role | undefined;
    router.push(role ? destinationForRole(role) : "/onboarding");
  };

  return (
    <Button variant={variant} size={size} onClick={onClick} disabled={pending} className={className}>
      {pending ? "Opening…" : authed ? "Go to dashboard →" : "Connect wallet"}
    </Button>
  );
}
