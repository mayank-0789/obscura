import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import { users, agents, budgets } from "@obscura-app/db";
import { makeTestDb, type TestDb } from "../helpers/test-db";
import { debitCap, revertCapForPeriod } from "../../lib/budget-ops";

// Real money-path SQL run against in-process Postgres (pglite): verifies the
// atomic cap predicate and the period-aware revert behave as intended — things a
// type-check can't catch.
describe("budget cap ops (integration · pglite)", () => {
  let tdb: TestDb;
  let agentId: string;

  beforeEach(async () => {
    tdb = await makeTestDb();
    const [u] = await tdb.db
      .insert(users)
      .values({ authId: "auth-1", email: "a@example.com" })
      .returning();
    const [a] = await tdb.db
      .insert(agents)
      .values({ userId: u!.id, name: "agent", etaAddress: "eta-1" })
      .returning();
    agentId = a!.id;
    await tdb.db.insert(budgets).values({
      agentId,
      period: "monthly",
      capInr: 1_000_000n,
      capUsdg: 10_000n,
      spentUsdg: 0n,
    });
  });

  afterEach(async () => {
    await tdb.close();
  });

  const spent = async () => {
    const [b] = await tdb.db
      .select({ spentUsdg: budgets.spentUsdg })
      .from(budgets)
      .where(eq(budgets.agentId, agentId));
    return b!.spentUsdg;
  };

  it("debits within the cap and returns the charged period", async () => {
    const charged = await debitCap(tdb.db, { agentId, amount: 4_000n });
    expect(charged).toBeInstanceOf(Date);
    expect(charged).toEqual(await periodStart());
    expect(await spent()).toBe(4_000n);
  });

  it("rejects an over-cap debit atomically (no partial debit)", async () => {
    expect(await debitCap(tdb.db, { agentId, amount: 8_000n })).toBeInstanceOf(Date);
    expect(await debitCap(tdb.db, { agentId, amount: 3_000n })).toBeNull();
    expect(await spent()).toBe(8_000n); // unchanged
  });

  it("reverts a spend charged in the current period", async () => {
    await debitCap(tdb.db, { agentId, amount: 4_000n });
    await revertCapForPeriod(tdb.db, {
      agentId,
      amount: 4_000n,
      chargedAt: new Date(),
    });
    expect(await spent()).toBe(0n);
  });

  it("does NOT revert a spend charged before the current period (no cross-period corruption)", async () => {
    await debitCap(tdb.db, { agentId, amount: 4_000n });
    // periodStart defaulted to now() at insert; a spend dated before it belongs to
    // an already-reset period and must NOT be reverted against the fresh one.
    const past = new Date(Date.now() - 60 * 60 * 1000);
    await revertCapForPeriod(tdb.db, { agentId, amount: 4_000n, chargedAt: past });
    expect(await spent()).toBe(4_000n); // unchanged
  });

  const periodStart = async () => {
    const [b] = await tdb.db
      .select({ periodStart: budgets.periodStart })
      .from(budgets)
      .where(eq(budgets.agentId, agentId));
    return b!.periodStart;
  };

  it("reverts on an exact charge-period match (explicit tag)", async () => {
    await debitCap(tdb.db, { agentId, amount: 4_000n });
    await revertCapForPeriod(tdb.db, {
      agentId,
      amount: 4_000n,
      chargePeriodStart: await periodStart(),
      chargedAt: new Date(),
    });
    expect(await spent()).toBe(0n);
  });

  it("does NOT revert when the charge-period tag is from a prior period", async () => {
    await debitCap(tdb.db, { agentId, amount: 4_000n });
    // Tag points at a period the budget already rolled past → skip the revert.
    const priorPeriod = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    await revertCapForPeriod(tdb.db, {
      agentId,
      amount: 4_000n,
      chargePeriodStart: priorPeriod,
      chargedAt: new Date(),
    });
    expect(await spent()).toBe(4_000n); // unchanged
  });
});
