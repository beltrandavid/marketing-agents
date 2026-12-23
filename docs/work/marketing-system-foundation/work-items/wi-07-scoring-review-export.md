---
id: WI-07
title: Prospects are scored, reviewed, and exported for two tenants
status: planned
tier: mvp
owner: unassigned
delivery_group: PG-03
requirements: &id001
- REQ-008
- REQ-009
depends_on:
- WI-06
- WI-05
required_reading:
- ../kickoff.md#req-008-discovery-finds-researches-and-scores-prospects-for-any-tenant
- ../kickoff.md#req-009-operators-review-evidence-and-export-approved-prospects
- ../design.md#relation-to-the-b2b-lead-generation-specification
- ../sources/2026-12-20-b2b-lead-generation-spec.md#5-ranking-that-i-can-audit
- ../sources/2026-12-20-b2b-lead-generation-spec.md#6-operator-experience-and-outputs
tests:
- id: WI-07-T01
  requirements: *id001
  kind: unit
  selector:
    runner: vitest
    name: msf WI-07-T01
- id: WI-07-T02
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-07-T02
- id: WI-07-T03
  requirements: *id001
  kind: manual
evidence: []
---

# WI-07: Prospects are scored, reviewed, and exported for two tenants

## Current state

- **Blockers:** None. The second tenant is the owner's marketing agency.
- **Next action:** Wait for this item's group to be selected; then read the required reading and write the first failing scenario test.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Operators review; the scorer is code. Owner unassigned.

## What

Delivers REQ-008's scoring and REQ-009: versioned deterministic scorer with feature breakdown and research confidence, review screen answering the five operator questions, approve and annotate, CSV and JSON export of approved, unsuppressed prospects. Accepted on the wedding tenant and the agency tenant without tenant-specific code.

## When

After WI-06.

## Where

Planned: `apps/worker/src/scoring/`, `apps/web/app/(console)/discovery/`.

## How

Rubrics come from the AudienceSpec. Score and confidence are separate numbers. The fit score is also written to the Score table from WI-21.

## Testing

### WI-07-T01: Scoring is deterministic and versioned

- **Preconditions/input:** A fixed feature set and rubric.
- **Action:** Score twice, then change the rubric version.
- **Expected result:** Identical results; the new version is recorded on new scores only.
- **Implementation/location:** Vitest. Selector name: `msf WI-07-T01`.

### WI-07-T02: Export excludes unapproved and suppressed prospects

- **Preconditions/input:** Five prospects: three approved, one suppressed among them.
- **Action:** Export.
- **Expected result:** Exactly two rows: the two approved, unsuppressed prospects. The suppressed prospect and both unapproved prospects are absent.
- **Implementation/location:** Vitest. Selector name: `msf WI-07-T02`.

### WI-07-T03: Both tenants get useful ranked lists

- **Preconditions/input:** Approved specs for the wedding and agency tenants.
- **Action:** Run discovery and review the top ten for each.
- **Expected result:** Each prospect's five questions are answerable from shown evidence within two minutes.
- **Implementation/location:** Manual review by the owner.

## Delivery

- **Implementation:** Not started. Delivery group: PG-03.
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** None beyond the open decisions in the kickoff.
