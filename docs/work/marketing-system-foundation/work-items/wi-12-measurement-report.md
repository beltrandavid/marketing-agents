---
id: WI-12
title: Weekly report shows outcomes by score from queries
status: planned
tier: mvp
owner: unassigned
delivery_group: PG-06
requirements: &id001
- REQ-014
depends_on:
- WI-11
required_reading:
- ../kickoff.md#req-014-results-are-measured-and-reported-weekly
- ../design.md#the-first-loop
tests:
- id: WI-12-T01
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-12-T01
- id: WI-12-T02
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-12-T02
evidence: []
---

# WI-12: Weekly report shows outcomes by score from queries

## Current state

- **Blockers:** None.
- **Next action:** Wait for this item's group to be selected; then read the required reading and write the first failing scenario test.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Analyst agent; operators read and forward reports. Owner unassigned.

## What

Delivers REQ-014: UTM generation, inbound form capture with consent records, conversion records, score-bucket analysis, weekly narrative report.

## When

After PG-05.

## Where

Planned: `apps/worker/src/measurement/`, `apps/worker/src/agents/analyst/`, `apps/web/app/(console)/reports/`.

## How

The Analyst may only cite numbers returned by its query tool.

## Testing

### WI-12-T01: Report numbers equal direct queries

- **Preconditions/input:** Seeded events for a week, with touches and conversions in three score buckets (high, medium, low).
- **Action:** Generate the report.
- **Expected result:** The report lists all three buckets, each with its touches, conversions, and conversion rate, and every number matches the corresponding SQL query.
- **Implementation/location:** Vitest. Selector name: `msf WI-12-T01`.

### WI-12-T02: Inbound form creates a contact with consent

- **Preconditions/input:** Two form submissions, one with the opt-in checkbox checked and one with it unchecked.
- **Action:** Submit each.
- **Expected result:** Each creates a contact, contact point, and consent row with evidence, and each consent row records the matching choice: opted in for the checked form, not opted in for the unchecked one.
- **Implementation/location:** Vitest. Selector name: `msf WI-12-T02`.

## Delivery

- **Implementation:** Not started. Delivery group: PG-06.
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** None beyond the open decisions in the kickoff.
