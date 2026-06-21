# Obscura — Trust Model (Beta)

> Plain-English statement of what Obscura protects, what it doesn't, and who you
> are trusting when you use the beta. We'd rather say this out loud than have you
> discover it later. Last updated for the mainnet-beta scope.

## TL;DR

- The beta is **custodial**: Obscura holds the keys and signs payments on your
  behalf. You are trusting the operator not to misuse funds.
- On-chain, your payments are **private**: the Umbra mixer breaks the link
  between payer and payee, so the public ledger does not reveal who paid whom.
- The privacy you get is **against the public chain and outside observers** — not
  against the operator, who necessarily can see flows to run the service.
- **Non-custodial** (you hold your own keys) is the planned v2 direction. It is
  not in the beta.

## What "custodial" means here

A single operator-held **master seed** deterministically derives every agent's
and every merchant's signing key. The server uses those keys to move money on
your behalf. Concretely, the operator *can*, by design, sign transactions for
any account. We run the beta this way so there are no wallets, seed phrases, or
gas for you to manage — you top up in INR and your agent just works.

The flip side, stated plainly: **you are trusting the operator** (and the
operator's key management) with custody during the beta.

## What is protected, and against whom

| Against… | Protected? | How |
|---|---|---|
| The **public blockchain** / anyone watching on-chain | ✅ Yes | Umbra mixer hides the payer↔payee link and amounts on-chain |
| **Merchants** correlating you across their payments | ✅ Yes | Per-merchant pseudonymous payer id (no raw, shared identifier) |
| A **database leak** reconstructing your full payment history | ⚠️ Partial (improving) | App-layer encryption of the stored payment graph is in progress; see "Known gaps" |
| A **logs leak** | ✅ Largely | Logs truncate addresses and omit exact amounts on routine paths |
| The **operator** | ❌ No | Custodial by design — the operator can see and move funds |

## What is NOT protected (be clear-eyed about this)

- **The operator can see your activity.** Running a custodial service means the
  server observes top-ups, balances, and payment flows. Privacy here is about the
  *public chain and third parties*, not the operator.
- **The operator could, in principle, move funds.** Custody = trust. There is no
  multisig or on-chain spend cap enforcing limits on the operator in the beta;
  protection is operational (secret management + a documented response plan), not
  cryptographic.
- **If the master seed leaks, all custodial balances are at risk.** If it is
  *lost*, encrypted balances are unrecoverable. (Hardening this — moving the seed
  into a real secret manager with a rotation/blast-radius plan — is a tracked
  Phase 1 item.)

## Known gaps being closed (Phase 1)

- **Stored payment graph encryption** (`transactions.counterparty / merchantHost
  / amountUsdg`): being designed so equality lookups and earnings aggregation
  still work. Until it lands, a database compromise could reveal historical
  payment details to whoever holds the dump.
- **Master seed → secret manager**: planned; today it is an environment secret.
- Operator-facing **refund/dispute logs** intentionally retain amounts (rare,
  needed for manual resolution); these are not part of the routine high-volume
  log path.

## The v2 direction (not in beta)

Move key-holding and signing into the agent SDK (a hybrid: fiat top-up stays
custodial, but spending becomes **agent-signed**). That deletes the master-seed
risk, the stored-graph custody risk, and custody at the root — at the cost of the
"no wallet to manage" simplicity. Planned, not built.

---

*This document is part of being honest with users and reviewers. If something
here is unclear or seems to contradict the code, that's a bug in the doc —
please flag it.*
