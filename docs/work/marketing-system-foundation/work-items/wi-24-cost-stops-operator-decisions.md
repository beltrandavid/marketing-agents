---
id: WI-24
title: Paid calls stop at a tool's maximum cost, and spending decisions belong to operators
status: in-progress
tier: mvp
owner: claude
delivery_group: PG-08
requirements: &id001
- REQ-015
- REQ-004
depends_on:
- WI-04
- WI-05
required_reading:
- ../kickoff.md#req-015-costs-are-metered-and-capped
- ../kickoff.md#req-004-consent-and-suppression-gate-every-contact
- ../design.md#failure-and-security
- ../design.md#decisions
- ../../../engineering/database.md
tests:
- id: WI-24-T01
  requirements:
  - REQ-015
  kind: integration
  path: ../../../../packages/db/src/cost-stops.test.ts
  selector:
    runner: vitest
    name: msf WI-24-T01
- id: WI-24-T02
  requirements:
  - REQ-015
  kind: integration
  path: ../../../../packages/db/src/cost-stops.test.ts
  selector:
    runner: vitest
    name: msf WI-24-T02
- id: WI-24-T03
  requirements:
  - REQ-015
  kind: integration
  path: ../../../../packages/db/src/cost-stops.test.ts
  selector:
    runner: vitest
    name: msf WI-24-T03
- id: WI-24-T04
  requirements: *id001
  kind: integration
  path: ../../../../packages/db/src/cost-stops.test.ts
  selector:
    runner: vitest
    name: msf WI-24-T04
- id: WI-24-T05
  requirements:
  - REQ-015
  kind: integration
  path: ../../../../apps/worker/src/workflows/metered-run.test.ts
  selector:
    runner: vitest
    name: msf WI-24-T05
evidence:
  - scenarios: [WI-24-T01, WI-24-T02, WI-24-T03, WI-24-T04]
    revision: "1a1c419c8d7b9195a991405a0029310ae1b5e33b"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16 with PostGIS installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-24')"
    limitations: "Local run on a freshly migrated test database (346 tests passed, with lint, typecheck, the documentation check, and a console production build); only documentation changed between that run and this revision. Postgres 16 here, 17 in CI and on Neon. Not yet run in CI or deployed. Tools are test doubles; no real provider enforced a maximum."
  - scenarios: [WI-24-T01, WI-24-T02, WI-24-T03, WI-24-T04, WI-24-T05]
    revision: "def619ff81ad341b5c95c7b3aa62d05ba4a9fcc3"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-24')"
    limitations: "Local run of the whole suite at this revision after the review fixes (362 tests passed, with lint, typecheck, and a console production build). Postgres 16 here, 17 in CI and on Neon. Not run on Neon. Tools are test doubles; no real provider enforced a maximum."
  - scenarios: [WI-24-T02]
    revision: "27dfdcc8eb5c43dc84442e49a17c4d039012b4cb"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-24')"
    limitations: "Local run of the whole suite at this revision after CodeRabbit's second review (368 tests passed, with lint and typecheck). Postgres 16 here, 17 in CI and on Neon. Not run on Neon. Tools are test doubles; no real provider enforced a maximum."
  - scenarios: [WI-24-T01, WI-24-T02, WI-24-T05]
    revision: "067778283943e3485b432e43d5c8ea78062d5861"
    date: "2026-12-25"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test"
    limitations: "Local run of the whole suite at this revision (388 tests passed, with lint and typecheck). The four new checks (a maximum below the ledger's precision, the run halted with the overrun, a stop cleared by id, another tenant's run) each failed before the change. The console's clear button was tried by hand in a headless browser against a scratch database, with no committed test: a page left open while the stop was cleared and a new one opened cleared nothing, and the reloaded page cleared the new stop and wrote one tool.resumed event. Postgres 16 here, 17 in CI and on Neon."
---

# WI-24: Paid calls stop at a tool's maximum cost, and spending decisions belong to operators

## Current state

- **Blockers:** None.
- **Next action:** Get the PG-08 pull request through CI and the adversarial review, then record evidence at its merge commit.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Workflows that make billable calls; admins who set limits and clear stops. Implemented by Claude; reviewed by the owner.

## What

Closes the PR 2 review findings that matter before discovery makes its first paid call, under REQ-015 and REQ-004:

- A billable tool states the most one call can cost, reserves that much, and is given that maximum to enforce with its provider. A call that still costs more is recorded in full, halts its run, and stops the tool for every tenant until an admin clears it (finding M1).
- Every tenant has a monthly cap, $100 unless an admin sets another, and an admin can change it; no run can be capped above $100 (M2).
- The circuit breaker counts a tool's consecutive failures per run, across every workflow sharing the run.
- An overrun settled after its month ended counts in the month it is settled (L1).
- Only an operator approves a contract, resolves a queued match, releases the kill switch, or creates a tenant, and an agent cannot record a grant of consent (M4, and M1 and M6 of the PR 4 review). Contract versions cannot be edited or deleted in the database (part of M3).
- Server actions check their bound arguments, an edit must name the version it was based on, and a refused approval is reported (L5).
- An email address given as an organization's domain is never a merge key (M6).

Excludes a separate database role for the apps (the rest of M3), per-account sign-in throttling (M5), and the findings listed as still open on WI-03, WI-04, and WI-05.

## When

With the schema changes, before WI-06 registers the first real billable tools.

## Where

- `packages/db/src/repositories/costs.ts` (reservation, settlement, the call gate, the budget-month rule), `tool-stops.ts` (platform-wide stops and the per-run failure count), `tenants.ts` (limits), `contracts.ts` and `consent.ts` (operator-only decisions). Tables `tool_stops` and `run_tool_failures` and the `cost_entries.tool` column come from migration 0005; the contract-version trigger from 0006.
- `apps/worker/src/workflows/metered-run.ts` and `apps/worker/src/costs/billable-tools.ts`.
- Console: stopped tools on the tenants page, limits on the tenant page, and the checks in `apps/web/app/(console)/tenants/[tenantId]/actions.ts`.

## How

Settlement cannot refuse money already spent, so the cap is enforced where it can be: the reservation is the tool's maximum, and an overrun proves that maximum wrong. The stop is opened in the same transaction that records the overrun, and both `reserveCost` and the call gate check it under the tenant's cost lock, so a call reserved before the stop does not start after it. The failure count is one row per tenant, run, and tool, updated under a row lock, with an event per call so a retried step counts once.

## Testing

### WI-24-T01: A call that costs more than its maximum stops the tool for every tenant

- **Preconditions/input:** Two tenants with running runs, each holding a reservation for the same tool, and a second tool.
- **Action:** Settle the first tenant's call above its reservation; then reserve and gate calls in both tenants; then clear the stop as an agent and as an operator.
- **Expected result:** The overrun is recorded in full with a `tool.stopped` event; reservations and the call gate refuse the tool in both tenants with scope `tool_stopped`; the other tool is unaffected; only an operator can clear the stop, after which calls reserve again. Three results at $0.10 settled against a $0.30 maximum are not an overrun, although their sum is not exactly 0.3 in floating point; $0.3001 is. The run whose call overran is halted in the same transaction and reserves nothing more. A stop is cleared by the id the admin was shown, and an older id clears nothing.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-24-T01`.

### WI-24-T02: Consecutive failures are counted per run, across workflows

- **Preconditions/input:** A run, a tool, and outcomes recorded under the ids of different workflows.
- **Action:** Record failures from different workflows, interleave one success, and record one call twice.
- **Expected result:** Failures from different workflows add up; a success starts the count again; a repeated record of the same call counts once and returns the count its first recording produced, even after another workflow's success; another run and another tool have their own counts. A count for another tenant's run is refused.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-24-T02`.

### WI-24-T03: Every tenant and run has a cap, and an overrun always counts in a month

- **Preconditions/input:** A tenant created without a cap; a run request above $100; two reservations recorded in the previous month.
- **Action:** Reserve against the default cap, lower it as an admin, start the run, and settle one old reservation below and one above its amount.
- **Expected result:** The tenant has the $100 default; only an operator changes it, with an event holding the old and new values; the lowered cap refuses the next reservation; the run above $100 is refused; the refund frees nothing this month and the overrun counts in this month.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-24-T03`.

### WI-24-T04: Decisions that let agents spend or send belong to an operator

- **Preconditions/input:** An agent actor, an operator actor, a service actor, a draft contract, and a contact point.
- **Action:** Approve the contract and record a consent grant and a revocation as each actor.
- **Expected result:** The agent's approval and grant are refused; the operator's and the service's grants are recorded; the agent's revocation is recorded. A stored contract version rejects edits and deletes in the database. Anything can engage the kill switch; only an operator can release it or create a tenant.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-24-T04`.

### WI-24-T05: A worker run honors a tool stop and the shared failure count

- **Preconditions/input:** Two tenants with metered runs calling the same tool, and a run shared by three workflows whose tool fails.
- **Action:** Let the first tenant's call cost more than its maximum, then start the second tenant's run; let the three workflows each fail once at the same time.
- **Expected result:** Each call is handed its maximum cost; after the overrun the second tenant's run ends without calling the tool; the shared run halts with `circuit_open` on the third failure although no workflow saw more than one.
- **Implementation/location:** Vitest against local Postgres with DBOS. Selector name: `msf WI-24-T05`.

## Delivery

- **Implementation:** Implemented in the PG-08 pull request. Delivery group: PG-08.
- **Pull request:** https://github.com/videofactsai/marketing-agents/pull/4
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** The platform feature entry describes what is implemented.
- **Database changes:** Recorded on WI-21, which shares migrations 0005 and 0006.
- **Remaining limitations:** A tool's maximum is only as good as its own enforcement with the provider: calls already in flight when a stop opens can each still overrun once, and each is recorded in full. No real billable tool is registered yet, so the first one (WI-06) must show how it holds its provider to the maximum. A stop is cleared by hand; nothing checks that the tool's maximum was corrected first. Tool stops and cap events appear in the console, not as notifications. The run cap maximum and the default tenant cap are constants in code.
- **From the PR 4 adversarial review, still open:** a run refused by a tool stop ends as `capped`, which is final, so it does not resume when the stop is cleared (L8), and the `tool.resumed` event is written only to the log of the tenant whose call opened the stop (L14). Failures are counted per run only: a provider outage halts each run after three failures and never stops the tool, and each failed call keeps its reservation as spent, so an outage can use up a tenant's monthly cap (M5). The first real tool (WI-06) needs a way to mark a failed call as not billed, and a cooling-off stop across runs. A tool whose maximum is $0 and that reports any cost is stopped, and any tenant's code can open a stop for any tool name by settling above a reservation (M4, the part that is not rounding). A tool that reports no cost or a cost that is not a number fails its run after the step's retries and is not stopped (L12). The breaker threshold a run may ask for is now capped at 10, and a tool name can be registered once (L11, fixed). A `service` or `system` actor can still record a consent grant, and any worker code can name itself one: the pipeline that first records consent needs a table of which actor may record which basis. The $100 default cap is per tenant and covers model, vendor, and sending costs together, while the owner's $100 was the vendor budget for the whole platform; the default is the owner's to choose.
- **From Copilot's review of 2026-12-25, fixed:** a tool cannot be registered with a maximum finer than $0.0001, which the ledger would have rounded up and then not read as overrun; the run is halted in the transaction that records the overrun and stops the tool, so another workflow sharing the run cannot start a call before the workflow's own halt; the console clears the stop it showed, by id, so a page left open does not clear a newer stop; a failure count for another tenant's run is refused and recorded before anything is written. A run whose in-flight call overruns while the tool is already stopped is halted as well.
