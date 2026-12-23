---
id: WI-03
title: Tenants, shared contracts, and the entity store exist with provenance
status: in-progress
tier: mvp
owner: claude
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
  path: ../../../../packages/db/src/tenant-isolation.test.ts
  selector:
    runner: vitest
    name: msf WI-03-T01
- id: WI-03-T02
  requirements: *id001
  kind: integration
  path: ../../../../packages/db/src/contracts.test.ts
  selector:
    runner: vitest
    name: msf WI-03-T02
- id: WI-03-T03
  requirements: *id001
  kind: integration
  path: ../../../../packages/db/src/entities.test.ts
  selector:
    runner: vitest
    name: msf WI-03-T03
evidence:
  - scenarios: [WI-03-T01, WI-03-T02, WI-03-T03]
    revision: "4eac549cc25299738e040ea9ac94b60bb748cda7"
    date: "2026-12-20"
    environment: "Local container, Node 22.23.5, Docker postgis/postgis:17-3.5"
    result: pass
    source: "npx vitest run -t 'msf WI-0[345]'"
    limitations: "Local run on a freshly migrated test database; CI passed on the first PR 2 push; this rerun follows the review fixes."
  - scenarios: [WI-03-T03]
    revision: "27dfdcc8eb5c43dc84442e49a17c4d039012b4cb"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selector 'msf WI-03-T03')"
    limitations: "Local run of the whole suite at this revision (368 tests passed). Adds a check that an edit or a merge that names no attribute keeps the name, address, and registry ID it sets, which pull request 4 had broken. Postgres 16 here, 17 in CI and on Neon."
---

# WI-03: Tenants, shared contracts, and the entity store exist with provenance

## Current state

- **Blockers:** None.
- **Next action:** Get the PG-02 pull request through CI and review, then record CI evidence at its merge commit.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Operators create and edit records; agents write entities through services. Implemented by Claude; reviewed by the owner.

## What

Delivers REQ-001 to REQ-003: tenant table and scoped data-access layer; schemas and tables for BusinessProfile, BrandVoice, AudienceSpec, Offer, and Campaign with versioning and JSON import and export; Organization, Person, ContactPoint, and Lead with field provenance, deterministic merge, and a review queue.

## When

After PG-01. First migration of the repository.

## Where

Contract schemas, export and import, and console form mapping in [packages/core/src/contracts/](../../../../packages/core/src/contracts/schemas.ts); provenance and normalization in [packages/core/src/entities/provenance.ts](../../../../packages/core/src/entities/provenance.ts). Schema in [packages/db/src/schema.ts](../../../../packages/db/src/schema.ts), SQL migrations in [packages/db/migrations/](../../../../packages/db/migrations/0000_initial_schema.sql), and the tenant-scoped data-access layer in [packages/db/src/repositories/](../../../../packages/db/src/repositories/entities.ts). The data-access layer lives in `packages/db` rather than `apps/worker/src/entities/` because the console and the worker both use it.

## How

Drizzle schema with reviewed SQL migrations. Every repository function takes a tenant context, filters every query by it, and records an `access.refused` event in the caller's tenant when a record is not in that tenant. Child rows reference parents through `(tenant_id, id)` foreign keys, so the database itself refuses a cross-tenant link. Contracts are stored as immutable versions; export is canonical JSON (sorted keys, defaults applied), and import keeps the contract's id and version so a round trip is byte-identical. Contract references point one way (an AudienceSpec lists its Offers; an Offer does not list AudienceSpecs), so any exported set imports in dependency order. Merge keys: normalized domain, registry ID, or place ID, under a per-tenant advisory lock; a name-only or conflicting match goes to the review queue. Contact points are keyed by a normalized value so every spelling of one destination shares one consent history: phones in E.164 (a number without a country code needs a `region`, and extensions are dropped), email as the bare validated address, postal case-folded, and social and form URLs in https without `www.` or a trailing slash. A value that cannot be normalized is refused. Provenance rows are insert-only.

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
- **Implementation/location:** Vitest against local Postgres, because reference checks read the tenant's contracts (kind changed from unit to integration on 2026-12-20). Selector name: `msf WI-03-T02`.

### WI-03-T03: Duplicate organizations merge and keep both sources

- **Preconditions/input:** The same domain from two sources.
- **Action:** Write both.
- **Expected result:** One organization with two provenance entries; an ambiguous name-only match lands in review.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-03-T03`.

## Delivery

- **Implementation:** Implemented in the PG-02 pull request. Delivery group: PG-02.
- **Pull request:** https://github.com/videofactsai/marketing-agents/pull/2
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Migrations:** `0000_initial_schema.sql` creates every table, index, and constraint on an empty database, plus the PostGIS extension; `0001_append_only_ledgers.sql` adds the insert-only triggers; `0002_contract_identity_and_ordering.sql` adds a `contracts` identity table (backfilled from existing versions), a foreign key from each lead to an audience-spec contract, a consent `sequence` column for stable ordering, and Better Auth's `auth_rate_limits` table. All create new objects or add columns to small tables, so they take brief locks; each sets a 2s lock timeout and 30s statement timeout. The 0002 backfill was checked on a local database that already held contract versions. `0003_run_links_and_cost_indexes.sql` adds the events-to-runs tenant foreign key, a partial index for the platform data-vendor sum, and a one-settlement-per-reservation unique index; checked on the same local database. `0004_tenant_scoped_links.sql` adds tenant-scoped foreign keys from an adjustment to its reservation and from an event to its campaign contract. Fix forward with a new migration. Run so far: local Docker Postgres and the test database, not Neon.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** Isolation is enforced in the data-access layer and by composite foreign keys; Postgres row-level security is not enabled. Nothing has run against Neon yet. Deferred from the PR 2 review to the discovery slice: a repeated contact-point write keeps its first `permittedUses` and there is no audited update path yet; a contact value shared by two entities stays with its first owner; and resolving a review item records the resolving operator, not the submitter, on operator-entered fields. From the PR 2 adversarial review (Dec 22 2026; findings in https://claude.ai/artifact/APm4jiGiWNhG3dzGttxJEt), closed in PG-08: an email address given as a domain is no longer a merge key (M6, WI-24), and a person can be erased from the ledgers (L6, WI-21). Still open: the phone region is passed by the caller; defaulting it from the tenant's business profile jurisdiction is not built. Suppression does not yet also match by person or organization. Importing a contract at the maximum version leaves it unsaveable (L4). Removing a whole tenant's data is not built.
