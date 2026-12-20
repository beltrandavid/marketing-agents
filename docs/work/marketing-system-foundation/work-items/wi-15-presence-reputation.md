---
id: WI-15
title: Presence agent manages listings and reviews
status: deferred
tier: future
owner: unassigned
reason: Outside the first loop; the owner chose to build it after the foundation ships (2026-12-20).
requirements: &id001
- REQ-019
depends_on: []
required_reading:
- ../kickoff.md#req-019-presence-listings-and-reputation-deferred
tests:
- id: WI-15-T01
  requirements: *id001
  kind: manual
evidence: []
---

# WI-15: Presence agent manages listings and reviews

## Current state

- **Blockers:** Deferred; see `reason`.
- **Next action:** None until the owner schedules it.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Owner unassigned.

## What

Records REQ-019 so it stays visible. Scope is in the Product Vision roster.

## When

Not scheduled.

## Where

Not applicable until planned.

## How

Plan as a new initiative or new groups when taken up.

## Testing

### WI-15-T01: Scope is planned before work starts

- **Preconditions/input:** This deferred item.
- **Action:** Plan it under the contract.
- **Expected result:** A planned item with concrete scenarios replaces this placeholder.
- **Implementation/location:** Manual planning check.

## Delivery

- **Implementation:** Not started. Delivery group: none (deferred).
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** Not planned in detail.
