---
id: WI-22
title: Imported outcome signals rank organizations and people by a versioned propensity score
status: planned
tier: fast-follow
owner: unassigned
delivery_group: PG-07
requirements: &id001
- REQ-027
depends_on:
- WI-07
- WI-21
required_reading:
- ../kickoff.md#req-027-imported-outcome-signals-produce-a-versioned-propensity-score
- ../design.md#account-maps-activity-and-propensity-scores
- ../../../engineering/database.md
- ../sources/2026-12-20-agent-negotiator-design-fit.md#discount-propensity
tests:
- id: WI-22-T01
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-22-T01
- id: WI-22-T02
  requirements: *id001
  kind: unit
  selector:
    runner: vitest
    name: msf WI-22-T02
- id: WI-22-T03
  requirements: *id001
  kind: manual
- id: WI-22-T04
  requirements: *id001
  kind: manual
- id: WI-22-T05
  requirements: *id001
  kind: unit
  selector:
    runner: vitest
    name: msf WI-22-T05
evidence: []
---

# WI-22: Imported outcome signals rank organizations and people by a versioned propensity score

## Current state

- **Blockers:** Real data needs an outcome export from Agent Negotiator, whose format is agreed with that product's owners. Fixtures are enough to build and test this item.
- **Next action:** After PG-03 merges, draft the import schema and share it with Agent Negotiator's owners.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Operators import files and read rankings; the scorer is code. Agent Negotiator's owners produce the export. Owner unassigned.

## What

Delivers REQ-027: ExternalRef and append-only OutcomeSignal tables, a validated file or API import, matching by external ID with unmatched records sent to review, and a deterministic, versioned propensity scorer configured by the tenant's rubric that writes Score rows with confidence and breakdown. Market signals (for example days on market and price drops) score organizations before outcomes exist. Excludes any change inside the Agent Negotiator repository.

## When

After PG-03. Real data arrives once Agent Negotiator exports it.

## Where

Planned: a new migration in `packages/db/migrations/`, `apps/worker/src/imports/`, `apps/worker/src/scoring/propensity/`, and a ranking view under `apps/web/app/(console)/`.

## How

Rubrics come from tenant configuration. Small samples shrink toward the organization's and its parent's averages so one outcome cannot top the list. Imports record source, import time, and payload hash.

## Testing

### WI-22-T01: Import links outcomes and quarantines unmatched records

- **Preconditions/input:** A fixture export with ten outcomes, two of them for unknown external IDs.
- **Action:** Import it twice.
- **Expected result:** Eight signals linked; two in review; the second import adds nothing.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-22-T01`.

### WI-22-T02: Propensity scores are reproducible and shrink small samples

- **Preconditions/input:** One representative with a single large discount and one with many similar discounts.
- **Action:** Score twice, then bump the scorer version.
- **Expected result:** Identical results; the single-outcome representative ranks below the consistent one with lower confidence; the new version applies to new scores only.
- **Implementation/location:** Vitest. Selector name: `msf WI-22-T02`.

### WI-22-T03: Rankings are useful on real Agent Negotiator data

- **Preconditions/input:** A real export from Agent Negotiator.
- **Action:** Review the top ten dealerships and representatives.
- **Expected result:** Each score's evidence is shown and the owner judges the order plausible.
- **Implementation/location:** Manual review by the owner.

### WI-22-T04: The ranking view works by keyboard

- **Preconditions/input:** The ranking view with scored dealerships and representatives.
- **Action:** Use only the keyboard to sort, filter, and open a score's evidence.
- **Expected result:** Every control is reachable with visible focus and readable contrast. Mobile layout is excluded for the internal console.
- **Implementation/location:** Manual check by the owner.

### WI-22-T05: Market features alone produce a score before any outcome exists

- **Preconditions/input:** Three organizations with market features recorded (for example days of supply and price against the local market) and zero OutcomeSignal rows for the tenant; one of the three has no market features either.
- **Action:** Score all three, then import one outcome for the first and score again.
- **Expected result:** The two with market features get a score from those features alone, with a confidence below any score backed by outcomes and a breakdown that names each feature and shows zero outcomes; the one with neither gets no score, not a zero; scoring twice gives identical results; after the import, the first organization's score uses the outcome and its confidence rises.
- **Implementation/location:** Vitest. Selector name: `msf WI-22-T05`.

## Delivery

- **Implementation:** Not started. Delivery group: PG-07.
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the prospect-discovery feature entry when delivered.
- **Remaining limitations:** Depends on Agent Negotiator's export for real data.
