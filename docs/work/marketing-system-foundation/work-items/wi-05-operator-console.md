---
id: WI-05
title: Operators sign in and manage tenants in the console
status: planned
tier: mvp
owner: unassigned
delivery_group: PG-02
requirements: &id001
- REQ-006
depends_on:
- WI-03
required_reading:
- ../kickoff.md#req-006-operators-manage-tenants-in-a-console
- ../design.md#architecture-and-data-flow
tests:
- id: WI-05-T01
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-05-T01
- id: WI-05-T02
  requirements: *id001
  kind: manual
evidence: []
---

# WI-05: Operators sign in and manage tenants in the console

## Current state

- **Blockers:** None.
- **Next action:** Wait for this item's group to be selected; then read the required reading and write the first failing scenario test.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Agency operators and admins. Owner unassigned.

## What

Delivers REQ-006: authentication for operators, tenant list and creation, contract editors with validation, run and cost views.

## When

After WI-03, in the same pull request.

## Where

Planned: `apps/web/app/(console)/`.

## How

Server-side session auth; all data access through the tenant-scoped layer.

## Testing

### WI-05-T01: Unauthenticated requests are refused

- **Preconditions/input:** No session.
- **Action:** Request a tenant page and API route.
- **Expected result:** Redirect to sign-in and 401 respectively; no data returned.
- **Implementation/location:** Vitest on route handlers. Selector name: `msf WI-05-T01`.

### WI-05-T02: Operator completes tenant setup without database access

- **Preconditions/input:** A signed-in operator.
- **Action:** Create a tenant, fill and approve an AudienceSpec.
- **Expected result:** Saved and approved with visible validation errors along the way.
- **Implementation/location:** Manual walkthrough.

## Delivery

- **Implementation:** Not started. Delivery group: PG-02.
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** None beyond the open decisions in the kickoff.
