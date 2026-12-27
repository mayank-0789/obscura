# Capped mainnet tests

Default to simulation. Use this only for an approved task that needs a real-money result. This is the protocol for a self-hosted test runner. Lane B is unavailable until that runner exists. Agents never read, print, copy or delete any key or backup.

## Before funding

1. Define the exact network, assets, operations, number of attempts, expected outcome and return route. Set hard per-transaction and aggregate caps per asset including fees, account creation, rent and return costs. Enforce it in the signing path. Reserve enough to return the funds.
2. The user starts the trusted test runner outside the agent sandbox. It creates a fresh dedicated wallet. It writes the key and backup to separate protected folders outside **every** repository and worktree. Never include them in worktree copies or cleanup. Use the denied paths in [INSTALL.md](../../../INSTALL.md).
3. The runner reopens each copy independently, signs a fresh challenge with each and verifies both signatures against the same public key. Stop on either failure. The runner prints **only the full public address**.
4. Before funding, the user checks the full address and network against the runner through a private channel. Check the complete return address independently too. Address poisoning puts lookalikes in history. Never copy from recent transfers or compare only the ends.
5. Record the task, operations, per-transaction and aggregate caps and return scope without sensitive identifiers. Run the approval command through the Claude guard and wait for human confirmation.

   `tools/workflow/bin/wf approve OB-### mainnet "<scope and cap>"`

   Replace placeholders with the actual task and bounds. Only the user funds the verified public address. Never request extra deposits to cover an unexpected shortfall.

## Run and return

- Before **each** transaction, including retries and return, the signing runner checks the live mainnet record for this task, branch and head. It expires after 24 hours. Check scope, destination and remaining budget including pending spends. Stop on expiry, mismatch, insufficient reserve or uncertainty. A new scope needs fresh approval.
- Run serially. If a response is lost, reconcile the original intent before continuing. Verify successful finality. Read back the chain state, balances and any corresponding database records. Keep only sanitised outcomes in task evidence. Never capture signing screens, addresses or transaction signatures.
- Return remaining funds to the user’s independently confirmed destination under live approval. Check all public and private balances, pending items, fees and residual rent. Report unresolved funds immediately.
- **Keep the key and backup until the user confirms receipt.** A zero balance alone cannot close the run. If return is blocked, preserve recovery access and log the next safe step. Never let teardown delete a key. Only after confirming the return and explicitly directing removal may the user retire both copies. Agents never do this.
