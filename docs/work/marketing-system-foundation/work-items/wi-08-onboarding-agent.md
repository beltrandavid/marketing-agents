---
id: WI-08
title: Onboarding drafts a cited Business Profile for approval
status: planned
tier: mvp
owner: unassigned
delivery_group: PG-04
requirements: &id001
- REQ-007
depends_on:
- WI-05
- WI-04
required_reading:
- ../kickoff.md#req-007-onboarding-drafts-a-business-profile-for-review
- ../design.md#agent-runtime
tests:
- id: WI-08-T01
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-08-T01
- id: WI-08-T02
  requirements: *id001
  kind: manual
evidence: []
---

# WI-08: Onboarding drafts a cited Business Profile for approval

## Current state

- **Blockers:** None.
- **Next action:** Wait for this item's group to be selected; then read the required reading and write the first failing scenario test.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Onboarding agent; operators approve. Owner unassigned.

## What

Delivers REQ-007: intake form, bounded site crawl, drafts of BusinessProfile, BrandVoice, conversion definitions, and AudienceSpecs with citations, routed to the approval inbox.

## When

After PG-02, alongside WI-09.

## Where

Planned: `apps/worker/src/agents/onboarding/`, `apps/web/app/(console)/onboarding/`.

## How

Unknown stays unknown; every filled field cites a page or an intake answer.

## Testing

### WI-08-T01: Every drafted field cites a source

- **Preconditions/input:** A recorded fixture site and intake answers.
- **Action:** Run onboarding with a stubbed model.
- **Expected result:** Every non-empty field has a citation; uncited output is rejected.
- **Implementation/location:** Vitest with fixtures. Selector name: `msf WI-08-T01`.

### WI-08-T02: Drafts for the first tenants need only edits

- **Preconditions/input:** The sites and intake answers of both first tenants: the wedding business and the owner's marketing agency.
- **Action:** Run onboarding for each and review.
- **Expected result:** For each tenant, the operator approves after edits without rewriting any section.
- **Implementation/location:** Manual review by the owner.

## Delivery

- **Implementation:** Not started. Delivery group: PG-04.
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** None beyond the open decisions in the kickoff.
