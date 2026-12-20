---
id: WI-04
title: Consent ledger, event log, durable workflows, and cost caps work
status: planned
tier: mvp
owner: unassigned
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
  selector:
    runner: vitest
    name: msf WI-04-T01
- id: WI-04-T02
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-04-T02
- id: WI-04-T03
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-04-T03
- id: WI-04-T04
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-04-T04
evidence: []
---

# WI-04: Consent ledger, event log, durable workflows, and cost caps work

## Current state

- **Blockers:** None.
- **Next action:** Wait for this item's group to be selected; then read the required reading and write the first failing scenario test.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Services and agents; operators see costs. Owner unassigned.

## What

Delivers REQ-004, REQ-005, and REQ-015: insert-only consent ledger with `canContact`; insert-only event log; DBOS durable workflows in the worker; cost records per tenant, agent, and run with caps and circuit breakers.

## When

After WI-03, in the same pull request.

## Where

Planned: `apps/worker/src/consent/`, `apps/worker/src/events/`, `apps/worker/src/workflows/`, `apps/worker/src/costs/`.

## How

Ledgers have no update or delete paths and a database rule enforcing it. Caps are checked before each billable call.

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
- **Expected result:** Stops after three calls with partial results saved and a cap event.
- **Implementation/location:** Vitest with DBOS on local Postgres. Selector name: `msf WI-04-T03`.

### WI-04-T04: Concurrent calls cannot overspend the cost cap

- **Preconditions/input:** A run with a 1.00 cap and a fake billable tool costing 0.30 per call.
- **Action:** Start four calls at once, before any cost is recorded.
- **Expected result:** At most three calls execute, recorded spend never exceeds 1.00, and the refused call records a cap event.
- **Implementation/location:** Vitest with DBOS on local Postgres. Selector name: `msf WI-04-T04`.

## Delivery

- **Implementation:** Not started. Delivery group: PG-02.
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** None beyond the open decisions in the kickoff.
