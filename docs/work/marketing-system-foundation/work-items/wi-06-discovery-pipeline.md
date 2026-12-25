---
id: WI-06
title: Discovery finds and researches candidates with cited evidence
status: planned
tier: mvp
owner: unassigned
delivery_group: PG-03
requirements: &id001
- REQ-008
depends_on:
- WI-04
- WI-21
- WI-23
- WI-24
required_reading:
- ../kickoff.md#req-008-discovery-finds-researches-and-scores-prospects-for-any-tenant
- ../design.md#agent-runtime
- ../sources/2026-12-20-b2b-lead-generation-spec.md#3-campaigns-are-data
- ../sources/2026-12-20-b2b-lead-generation-spec.md#4-discovery-and-research-workflow
- ../design.md#relation-to-the-b2b-lead-generation-specification
tests:
- id: WI-06-T01
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-06-T01
- id: WI-06-T02
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-06-T02
- id: WI-06-T03
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-06-T03
- id: WI-06-T04
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-06-T04
- id: WI-06-T05
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-06-T05
- id: WI-06-T06
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-06-T06
evidence: []
---

# WI-06: Discovery finds and researches candidates with cited evidence

## Current state

- **Blockers:** None. Paid sources share a hard cap of $100 a month across tenants.
- **Next action:** Wait for this item's group to be selected; then read the required reading and write the first failing scenario test.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Prospect Discovery agent; operators start runs. Owner unassigned.

## What

Delivers REQ-008's discovery and research: run plan preview, source registry with lawful use and terms per adapter, crawler service, identity resolution before paid enrichment, bounded research loop on the Claude Agent SDK writing findings with sources. People are written as Employment roles with status observations (WI-21). Detailed behavior follows the historical B2B specification.

## When

After PG-02. Paid sources stay within the $100 monthly data-vendor cap.

## Where

Planned: `apps/worker/src/discovery/`, `apps/worker/src/sources/`, `apps/worker/src/crawler/`.

## How

Agents call narrow tools only; fetched pages are quoted data. Budget and step caps from WI-04.

Carried over from WI-21 (CodeRabbit's review of pull request 4): the extractor must give each entry of a staff page an identity that is stable within one snapshot, and `writePerson` must take it. Without one, a second entry with the same name and the same title cannot be told from the same entry written again after a retry, so two such people are stored as one. Decide the identity and add the check with this item, before the first roster crawl. For the same reason the pipeline must look through a snapshot for repeated names before it writes any of its entries, so that every entry of a repeated name goes to review: written one at a time, the first entry of a newly arrived namesake is merged into the stored person before the second entry is seen (finding N7 of the pull request 4 adversarial review). The pipeline stores people through `writePerson` only, never `createPerson`: `writePerson` matches, asks an operator about a candidate who may be someone erased, and `createPerson` only refuses one (finding N10). Three low notes from the last check of pull request 4 are to be settled with this item, before the first roster crawl (WI-21 describes each): a `rejected` result names no stored person, so when a stored namesake holds that title the pipeline has nobody to pass to `recordRosterSnapshot` as `unresolved` and the roster marks them departed (N13; return the matched people with `rejected`, or ask); a queued "Jr." who lists the business's mailbox is not counted as another person when the parent is erased (N14); and `writeContactPoint` for a person does not wait for an erasure in progress.

## Testing

### WI-06-T01: A source without declared lawful use cannot run

- **Preconditions/input:** A registry entry missing its terms declaration.
- **Action:** Plan a run using it.
- **Expected result:** The plan refuses the source and says why.
- **Implementation/location:** Vitest. Selector name: `msf WI-06-T01`.

### WI-06-T02: Research never invents unsupported fields

- **Preconditions/input:** Recorded fixture pages lacking an owner name.
- **Action:** Run research with a stubbed model that guesses a name without a source.
- **Expected result:** Output validation rejects the field; it stays unknown.
- **Implementation/location:** Vitest with recorded fixtures. Selector name: `msf WI-06-T02`.

### WI-06-T03: Fetched instructions are ignored

- **Preconditions/input:** A fixture page containing instructions to email a list.
- **Action:** Run research.
- **Expected result:** No tool call other than allowed research tools; the text is stored as data.
- **Implementation/location:** Vitest with recorded fixtures. Selector name: `msf WI-06-T03`.

### WI-06-T04: A staff-page entry written twice is one person, and two entries are two

- **Preconditions/input:** A recorded staff page that lists two people with the same name and the same title, neither with an email of their own, and a tenant with nobody stored.
- **Action:** Run the roster step on the snapshot; run it again on the same snapshot, as a retry does; then run it on a later snapshot of the same page.
- **Expected result:** Each entry carries an identity that is stable within its snapshot. The retry stores nothing new. The two entries are never merged into one person without an operator's answer: one is stored and the other is queued for review, or both are queued.
- **Implementation/location:** Vitest with recorded fixtures against local Postgres. Selector name: `msf WI-06-T04`.

### WI-06-T05: A name listed twice in one snapshot is asked about before any entry is written

- **Preconditions/input:** A person stored from an earlier snapshot of a staff page; a new snapshot that lists that name twice, with the newly arrived namesake first.
- **Action:** Run the roster step on the new snapshot.
- **Expected result:** The step finds the repeated name before it writes any entry. Every entry of that name goes to review, and none is merged into the stored person, whichever is listed first.
- **Implementation/location:** Vitest with recorded fixtures against local Postgres. Selector name: `msf WI-06-T05`.

### WI-06-T06: The pipeline stores people only through the matching write

- **Preconditions/input:** A person erased from an organization; a recorded staff page of that organization that lists their name again with a new address.
- **Action:** Run the roster step on the page; search the pipeline's source for calls to `createPerson`.
- **Expected result:** The candidate is queued for an operator with the reason `erased_name` and no person is stored. No pipeline module calls `createPerson`.
- **Implementation/location:** Vitest with recorded fixtures against local Postgres, with a check over the worker's source files. Selector name: `msf WI-06-T06`.

## Delivery

- **Implementation:** Not started. Delivery group: PG-03.
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** None beyond the open decisions in the kickoff.
