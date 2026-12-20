---
id: WI-09
title: Action Gateway and approval inbox gate every external action
status: planned
tier: mvp
owner: unassigned
delivery_group: PG-04
requirements: &id001
- REQ-010
- REQ-011
depends_on:
- WI-04
- WI-05
required_reading:
- ../kickoff.md#req-010-the-action-gateway-is-the-only-path-to-external-effects
- ../kickoff.md#req-011-approvals-and-autonomy-levels-govern-actions
- ../design.md#failure-and-security
- ../design.md#compatibility-and-rollout
- ../../../engineering/database.md
tests:
- id: WI-09-T01
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-09-T01
- id: WI-09-T02
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-09-T02
- id: WI-09-T03
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-09-T03
- id: WI-09-T04
  requirements:
  - REQ-010
  kind: integration
  selector:
    runner: vitest
    name: msf WI-09-T04
evidence: []
---

# WI-09: Action Gateway and approval inbox gate every external action

## Current state

- **Blockers:** Partial. The live email adapter (Instantly, per-tenant outreach domains) waits on buying those accounts and on verifying current legal and sender rules. The gateway checks, dry-run, approvals, and autonomy can proceed.
- **Next action:** Wait for this item's group to be selected; then read the required reading and write the first failing scenario test.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

All agents request actions; operators approve; admins set autonomy and kill switches. Owner unassigned.

## What

Delivers REQ-010 and REQ-011: ActionRequest lifecycle, checks for consent, budget, policy, approval, rate, window, and idempotency; dry-run default; per-tenant and global kill switch; email adapter behind the gateway, with per-mailbox daily caps and per-tenant outreach domains; approval inbox with diff, edit, batch; autonomy levels with automatic downgrade.

## When

After PG-02. The live email adapter waits on buying the outreach accounts and on verifying sender rules; dry-run does not.

## Where

Planned: `apps/worker/src/gateway/`, `apps/web/app/(console)/approvals/`.

## How

The gateway is the only holder of channel credentials. Legal and sender rules are verified against current sources before merge.

## Testing

### WI-09-T01: Each failed check refuses the action

- **Preconditions/input:** Requests failing consent, budget, policy, approval, rate limit, and send window in turn.
- **Action:** Submit each.
- **Expected result:** Each is refused with its reason and an `action.refused` event; nothing is sent.
- **Implementation/location:** Vitest. Selector name: `msf WI-09-T01`.

### WI-09-T02: Retries never duplicate an executed action

- **Preconditions/input:** An approved send and a fake adapter.
- **Action:** Submit it twice with the same idempotency key, including after a simulated crash.
- **Expected result:** The adapter is called once.
- **Implementation/location:** Vitest with DBOS. Selector name: `msf WI-09-T02`.

### WI-09-T03: Kill switch and automatic downgrade take effect immediately

- **Preconditions/input:** A tenant at approve-batch autonomy.
- **Action:** Record a complaint, then flip the kill switch.
- **Expected result:** The next request needs per-item approval; after the switch all requests are refused.
- **Implementation/location:** Vitest. Selector name: `msf WI-09-T03`.

### WI-09-T04: Dry-run never executes

- **Preconditions/input:** A tenant in dry-run with an approved, valid send and a fake adapter.
- **Action:** Submit the request.
- **Expected result:** Every check runs and is recorded with an `action.dry_run` event; the adapter is never called.
- **Implementation/location:** Vitest. Selector name: `msf WI-09-T04`.

## Delivery

- **Implementation:** Not started. Delivery group: PG-04.
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** None beyond the open decisions in the kickoff.
