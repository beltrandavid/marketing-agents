---
id: WI-10
title: Outbound copy is grounded and passes compliance review
status: planned
tier: mvp
owner: unassigned
delivery_group: PG-05
requirements: &id001
- REQ-013
depends_on:
- WI-07
- WI-09
required_reading:
- ../kickoff.md#req-013-outbound-copy-is-grounded-and-reviewed
- ../design.md#failure-and-security
tests:
- id: WI-10-T01
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-10-T01
- id: WI-10-T02
  requirements: *id001
  kind: unit
  selector:
    runner: vitest
    name: msf WI-10-T02
- id: WI-10-T03
  requirements: *id001
  kind: unit
  selector:
    runner: vitest
    name: msf WI-10-T03
evidence: []
---

# WI-10: Outbound copy is grounded and passes compliance review

## Current state

- **Blockers:** None.
- **Next action:** Wait for this item's group to be selected; then read the required reading and write the first failing scenario test.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Creative Studio and Compliance Reviewer agents. Owner unassigned.

## What

Delivers REQ-013: copy drafts from findings, approved claims, and Brand Voice with lineage; reviewer verdicts of pass, fix, or escalate. For contacts from discovery, first-touch copy must include the privacy-notice link, and the reviewer fails copy without it.

## When

After PG-03 and PG-04, with WI-11.

## Where

Planned: `apps/worker/src/agents/creative/`, `apps/worker/src/agents/compliance/`.

## How

The reviewer runs as a separate model call with its own prompt and sees sources, not the drafter's reasoning.

## Testing

### WI-10-T01: Invented facts and banned claims are caught

- **Preconditions/input:** A seeded set of twenty drafts, eight with planted problems.
- **Action:** Run the reviewer.
- **Expected result:** All eight planted problems get fix or escalate, and at least ten of the twelve clean drafts pass.
- **Implementation/location:** Vitest with a golden set (live model, recorded). Selector name: `msf WI-10-T01`.

### WI-10-T02: A draft without a passing verdict cannot be requested

- **Preconditions/input:** Three drafts: one with a fix verdict, one with an escalate verdict, and one with no verdict.
- **Action:** Request a send for each.
- **Expected result:** Each request is refused before reaching the gateway.
- **Implementation/location:** Vitest. Selector name: `msf WI-10-T02`.

### WI-10-T03: First-touch copy without the privacy-notice link is not approved

- **Preconditions/input:** Four drafts to the same prospect, otherwise clean: a first touch that links the tenant's privacy notice, a first touch with no link, a first touch whose link points somewhere other than the tenant's notice, and a follow-up with no link to a prospect whose first touch carried it.
- **Action:** Run the reviewer on each.
- **Expected result:** The first touch with the tenant's link passes; the two first touches without it get a fix verdict that names the missing notice and cannot be requested for sending; the follow-up passes. The check is a rule in code on the draft and the tenant's configured notice address, not a model judgment.
- **Implementation/location:** Vitest. Selector name: `msf WI-10-T03`.

## Delivery

- **Implementation:** Not started. Delivery group: PG-05.
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** None beyond the open decisions in the kickoff.
