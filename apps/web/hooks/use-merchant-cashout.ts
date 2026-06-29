"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/session";
import { useAuthedFetch } from "@/hooks/use-authed-fetch";
import { parseApiError } from "@/lib/parse-api-error";

export type PayoutStatus = "pending" | "confirmed" | "failed" | "uncertain";

export type Payout = {
  id: string;
  destinationWallet: string;
  grossUsdg: string;
  netUsdg: string;
  feeUsdg: string;
  status: PayoutStatus;
  queueSignature: string | null;
  createdAt: string;
  confirmedAt: string | null;
};

/** On-chain ETA balance (micros) — the cash-out-able amount. On-demand only. */
export function useMerchantBalance(enabled: boolean) {
  const { status } = useSession();
  const authedFetch = useAuthedFetch();
  return useQuery<{ availableUsdg: string }>({
    queryKey: ["merchant", "me", "balance"],
    enabled: enabled && status === "authenticated",
    retry: false,
    staleTime: 5_000,
    queryFn: async () => {
      const res = await authedFetch("/api/merchants/me/balance");
      if (!res.ok) throw new Error(`api_error_${res.status}`);
      return res.json();
    },
  });
}

export function useMerchantPayouts(enabled: boolean) {
  const { status } = useSession();
  const authedFetch = useAuthedFetch();
  return useQuery<{ payouts: Payout[] }>({
    queryKey: ["merchant", "me", "payouts"],
    enabled: enabled && status === "authenticated",
    // Poll fast (3s) while a cash-out is settling so it flips to confirmed almost
    // immediately, slow (20s) when nothing is in flight.
    refetchInterval: (query) => {
      const inFlight = query.state.data?.payouts.some(
        (p) => p.status === "pending" || p.status === "uncertain",
      );
      return inFlight ? 3_000 : 20_000;
    },
    retry: false,
    queryFn: async () => {
      const res = await authedFetch("/api/merchants/me/payouts");
      if (!res.ok) throw new Error(`api_error_${res.status}`);
      return res.json();
    },
  });
}

export type CashoutResult = {
  payoutId: string;
  status: "confirmed";
  netUsdg: string;
  feeUsdg: string;
  queueSignature: string;
};

export function useCashout() {
  const authedFetch = useAuthedFetch();
  const queryClient = useQueryClient();
  return useMutation<
    CashoutResult,
    Error,
    { amountUsdc: number; idempotencyKey: string }
  >({
    mutationFn: async ({ amountUsdc, idempotencyKey }) => {
      const res = await authedFetch("/api/merchants/me/cashout", {
        method: "POST",
        body: JSON.stringify({ amountUsdc, idempotencyKey }),
      });
      if (!res.ok) throw new Error(await parseApiError(res));
      return res.json();
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["merchant", "me", "payouts"] });
      void queryClient.invalidateQueries({ queryKey: ["merchant", "me", "balance"] });
    },
  });
}

export function useUpdatePayoutWallet() {
  const authedFetch = useAuthedFetch();
  const queryClient = useQueryClient();
  return useMutation<{ payoutWallet: string }, Error, string>({
    mutationFn: async (payoutWallet) => {
      const res = await authedFetch("/api/merchants/me", {
        method: "PATCH",
        body: JSON.stringify({ payoutWallet }),
      });
      if (!res.ok) throw new Error(await parseApiError(res));
      return res.json();
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["merchant", "me"] });
    },
  });
}
