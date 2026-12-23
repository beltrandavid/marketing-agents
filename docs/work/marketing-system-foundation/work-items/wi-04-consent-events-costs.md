---
id: WI-04
title: Consent ledger, event log, durable workflows, and cost caps work
status: in-progress
tier: mvp
owner: claude
delivery_group: PG-02
requirements: &id001
- REQ-004
- REQ-005
- REQ-015
depends_on:
- WI-03
required_reading:
- ../kickoff.md#req-004-consent-and-suppression-gate-every-contact
- ../kickoff.md#req-005-every-action-and-outcome-is-an-event
- ../kickoff.md#req-015-costs-are-metered-and-capped
- ../design.md#contracts-and-integration
- ../design.md#failure-and-security
- ../../../engineering/database.md
tests:
- id: WI-04-T01
  requirements: *id001
  kind: unit
  path: ../../../../packages/core/src/consent/can-contact.test.ts
  selector:
    runner: vitest
    name: msf WI-04-T01
- id: WI-04-T02
  requirements: *id001
  kind: integration
  path: ../../../../packages/db/src/ledgers.test.ts
  selector:
    runner: vitest
    name: msf WI-04-T02
- id: WI-04-T03
  requirements: *id001
  kind: integration
  path: ../../../../apps/worker/src/workflows/metered-run.test.ts
  selector:
    runner: vitest
    name: msf WI-04-T03
- id: WI-04-T04
  requirements: *id001
  kind: integration
  path: ../../../../apps/worker/src/workflows/metered-run.test.ts
  selector:
    runner: vitest
    name: msf WI-04-T04
evidence:
  - scenarios: [WI-04-T01, WI-04-T02, WI-04-T03, WI-04-T04]
    revision: "4eac549cc25299738e040ea9ac94b60bb748cda7"
    date: "2026-12-20"
    environment: "Local container, Node 22.23.5, Docker postgis/postgis:17-3.5"
    result: pass
    source: "npx vitest run -t 'msf WI-0[345]'"
    limitations: "Local run with DBOS 5.9.0 on a freshly migrated test database; CI passed on the first PR 2 push; this rerun follows the review fixes."
---

# WI-04: Consent ledger, event log, durable workflows, and cost caps work

## Current state

- **Blockers:** None.
- **Next action:** Get the PG-02 pull request through CI and review, then record CI evidence at its merge commit.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Services and agents; operators see costs. Implemented by Claude; reviewed by the owner.

## What

Delivers REQ-004, REQ-005, and REQ-015: insert-only consent ledger with `canContact`; insert-only event log; DBOS durable workflows in the worker; cost records per tenant, agent, and run with caps and circuit breakers.

## When

After WI-03, in the same pull request.

## Where

The deterministic `canContact` in [packages/core/src/consent/can-contact.ts](../../../../packages/core/src/consent/can-contact.ts); the ledger, event, and cost repositories in [packages/db/src/repositories/](../../../../packages/db/src/repositories/consent.ts); the append-only triggers in [packages/db/migrations/0001_append_only_ledgers.sql](../../../../packages/db/migrations/0001_append_only_ledgers.sql); DBOS set-up and the metered run workflow in [apps/worker/src/workflows/metered-run.ts](../../../../apps/worker/src/workflows/metered-run.ts) and [apps/worker/src/costs/](../../../../apps/worker/src/costs/billable-tools.ts). Consent, events, and costs live in shared packages rather than `apps/worker/src/` because the console reads them and the gateway will call them.

## How

The consent decision orders records by the ledger sequence (the order we recorded them), never by the writer-supplied `effectiveAt`: a revocation recorded after a grant wins even when backdated, only a grant recorded after the last revocation counts, and a revocation or suppression blocks from the earlier of its effective and recorded times. A consent record or suppression dated more than five minutes in the future is refused. Ledgers (consent records, suppressions, events, cost entries, field provenance) have no update or delete paths, and database triggers reject UPDATE, DELETE, and TRUNCATE. Event types are checked as `object.past_tense_verb` in code and by a database constraint. Each billable call first reserves its estimated cost under advisory locks taken in a fixed order (platform, tenant, run), checking the run cap, the tenant's monthly cap when one is set (a tenant with no cap skips that check), and for data vendors the platform-wide $100 monthly cap, which is fixed in code so no caller can raise it; the tenant's kill switch refuses the reservation outright, and is checked again under the same tenant lock right before the provider is called, together with whether the run was halted or failed (a call stopped there releases its reservation). Budget-month checks use the time read after the locks are taken. Caps round down to the ten-thousandth; tenant ids use one lowercase spelling so every lock key matches. After the call one adjustment (enforced by a unique index) settles the actual cost; an actual cost above the reservation is recorded in full with a `cost.overrun` event and halts the run. Charges finer than a ten-thousandth of a dollar round up, and an adjustment counts in its reservation's budget month. A reused idempotency key is replayed only for the identical request. Money is compared in integer ten-thousandths of a dollar. The metered run workflow stops as `capped` with partial results kept, and as `halted` after three consecutive tool failures (circuit breaker). The tool call and the recording of its result are separate steps, so a database error is retried instead of counted as a tool failure, and results are keyed by call (workflow and position) so a retry cannot save one twice while calls from other workflows on the same run are all kept. Before each call a `tool.called` marker is written; if a crash interrupted an earlier attempt, a tool whose provider does not deduplicate keys is not called again (counted as a failure, reservation kept). A step that still fails after retries marks the run `failed`. A run shared by several workflows names its owner in `workflow_id`, and only the owner marks it completed. Events can only reference runs and campaign contracts of their own tenant (foreign keys, plus a kind check for campaigns), and an adjustment can only settle a reservation of its own tenant.

## Testing

### WI-04-T01: canContact honors basis, expiry, revocation, and suppression

- **Preconditions/input:** Contact points with each consent basis, an expired implied consent, a revocation, and a bounce.
- **Action:** Call `canContact` for email marketing.
- **Expected result:** Only valid, unexpired, unrevoked, unsuppressed points return true.
- **Implementation/location:** Vitest. Selector name: `msf WI-04-T01`.

### WI-04-T02: Ledgers are append-only

- **Preconditions/input:** Existing consent and event rows.
- **Action:** Attempt update and delete through the database.
- **Expected result:** Both fail.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-04-T02`.

### WI-04-T03: A run stops cleanly at its cost cap

- **Preconditions/input:** A run with a 1.00 cap and a fake billable tool costing 0.30 per call.
- **Action:** Run the workflow.
- **Expected result:** Stops after three calls with partial results saved and a cap event. Failure cases in the same selector: three consecutive tool failures halt the run as `halted` with a `circuit.opened` event and no further calls; starting a finished workflow again with the same id repeats no call, and saving the same call's result again keeps one copy.
- **Implementation/location:** Vitest with DBOS on local Postgres. Selector name: `msf WI-04-T03`.

### WI-04-T04: Concurrent calls cannot overspend the cost cap

- **Preconditions/input:** A run with a 1.00 cap and a fake billable tool costing 0.30 per call.
- **Action:** Start four calls at once, before any cost is recorded.
- **Expected result:** At most three calls execute, recorded spend never exceeds 1.00, the refused call records a cap event, and each of the three paid calls keeps its own result. In the same selector, the platform-wide $100 data-vendor cap refuses a second tenant's call once the month's vendor spend would pass $100.
- **Implementation/location:** Vitest with DBOS on local Postgres. Selector name: `msf WI-04-T04`.

## Delivery

- **Implementation:** Implemented in the PG-02 pull request. Delivery group: PG-02.
- **Pull request:** https://github.com/videofactsai/marketing-agents/pull/2
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** The legal meaning of each consent basis is drafted from model knowledge and must be verified before WI-09. Operator alerts for a reached cap are events shown in the console, not notifications. A failed billable call keeps its full reservation as spent. A database error after a successful call is retried by the recording step (up to five attempts) but has no dedicated test yet. Nothing has run on Railway or Neon yet. Closed in PG-08 (WI-24): the circuit breaker now counts failures per run across workflows. Still deferred from the PR 2 review: a reservation left unstarted across month-end is still charged to its old month instead of being rebooked; and the call gate cannot stop a call that passed it in the moment before an admin engaged the kill switch (closing that gap needs the PG-04 gateway's in-flight tracking). From the PR 2 adversarial review (Dec 22 2026; findings in https://claude.ai/artifact/APm4jiGiWNhG3dzGttxJEt), closed in PG-08 (WI-24): a call that costs more than its tool's maximum now stops the tool for every tenant (M1); every tenant has a changeable monthly cap and run caps have a platform maximum (M2); only an operator approves a contract and an agent cannot record a consent grant (M4); an overrun settled after month end counts in the month it is settled (L1); and `contract_versions` has an immutability trigger (part of M3). Still open: the append-only triggers can be disabled by the app's own role, which owns the tables; the fix is a separate owner role for migrations and an INSERT/SELECT-only app role, set up when the databases are created on Neon, and the person-erasure function already runs with the owner's rights, so it keeps working then once that app role is granted `EXECUTE` on `erase_person`, which migration 0006 revoked from everyone (rest of M3; WI-21-T08 shows a role that owns nothing erasing through the function and being refused any other change to the ledgers). For the `service` purpose only a bounce blocks, so a complaint suppression still allows a reply; confirm whether that is intended (L7). `DBOS_SYSTEM_DATABASE_URL` serves as the application database's direct URL despite its name (L8).
