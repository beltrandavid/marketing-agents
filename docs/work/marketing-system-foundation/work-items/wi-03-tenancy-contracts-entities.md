---
id: WI-03
title: Tenants, shared contracts, and the entity store exist with provenance
status: planned
tier: mvp
owner: unassigned
delivery_group: PG-02
requirements: &id001
- REQ-001
- REQ-002
- REQ-003
depends_on:
- WI-02
required_reading:
- ../kickoff.md#req-001-data-is-isolated-by-tenant
- ../kickoff.md#req-002-shared-contracts-are-versioned-validated-data
- ../kickoff.md#req-003-entities-keep-provenance-and-resolve-identity
- ../design.md#contracts-and-integration
- ../design.md#failure-and-security
- ../../../engineering/database.md
tests:
- id: WI-03-T01
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-03-T01
- id: WI-03-T02
  requirements: *id001
  kind: unit
  selector:
    runner: vitest
    name: msf WI-03-T02
- id: WI-03-T03
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-03-T03
evidence: []
---

# WI-03: Tenants, shared contracts, and the entity store exist with provenance

## Current state

- **Blockers:** None.
- **Next action:** Wait for this item's group to be selected; then read the required reading and write the first failing scenario test.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Operators create and edit records; agents write entities through services. Owner unassigned.

## What

Delivers REQ-001 to REQ-003: tenant table and scoped data-access layer; schemas and tables for BusinessProfile, BrandVoice, AudienceSpec, Offer, and Campaign with versioning and JSON import and export; Organization, Person, ContactPoint, and Lead with field provenance, deterministic merge, and a review queue.

## When

After PG-01. First migration of the repository.

## Where

Planned: `packages/core/src/contracts/`, `packages/db/` (schema and migrations), `apps/worker/src/entities/`.

## How

Drizzle schema with reviewed SQL migrations. Every repository function takes a tenant context. Merge keys: normalized domain, registry ID, or place ID; anything else goes to review.

## Testing

### WI-03-T01: Cross-tenant access is refused

- **Preconditions/input:** Two tenants with one organization each.
- **Action:** Read and update tenant B's record with tenant A's context.
- **Expected result:** Both calls fail; tenant B's record is unchanged; a refusal event is written.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-03-T01`.

### WI-03-T02: Contracts round-trip and reject bad references

- **Preconditions/input:** A valid AudienceSpec and one referencing a missing Offer.
- **Action:** Export then import the valid one; save the invalid one.
- **Expected result:** Round-trip is byte-identical; the invalid save fails with a field error.
- **Implementation/location:** Vitest. Selector name: `msf WI-03-T02`.

### WI-03-T03: Duplicate organizations merge and keep both sources

- **Preconditions/input:** The same domain from two sources.
- **Action:** Write both.
- **Expected result:** One organization with two provenance entries; an ambiguous name-only match lands in review.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-03-T03`.

## Delivery

- **Implementation:** Not started. Delivery group: PG-02.
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** None beyond the open decisions in the kickoff.
