---
id: WI-23
title: Entity types inherit fields from industry layers and tenant layers
status: in-progress
tier: mvp
owner: claude
delivery_group: PG-08
requirements: &id001
- REQ-028
depends_on:
- WI-04
required_reading:
- ../kickoff.md#req-028-entity-types-inherit-fields-from-industry-layers-and-tenant-layers
- ../design.md#entity-types-from-industry-and-tenant-layers
- ../design.md#contracts-and-integration
- ../../../engineering/database.md
tests:
- id: WI-23-T01
  requirements: *id001
  kind: unit
  path: ../../../../packages/core/src/entity-types/entity-types.test.ts
  selector:
    runner: vitest
    name: msf WI-23-T01
- id: WI-23-T02
  requirements: *id001
  kind: unit
  path: ../../../../packages/core/src/entity-types/entity-types.test.ts
  selector:
    runner: vitest
    name: msf WI-23-T02
- id: WI-23-T03
  requirements: *id001
  kind: integration
  path: ../../../../packages/db/src/entity-types.test.ts
  selector:
    runner: vitest
    name: msf WI-23-T03
- id: WI-23-T04
  requirements: *id001
  kind: integration
  path: ../../../../packages/db/src/entity-types.test.ts
  selector:
    runner: vitest
    name: msf WI-23-T04
- id: WI-23-T05
  requirements: *id001
  kind: integration
  path: ../../../../packages/db/src/entity-types.test.ts
  selector:
    runner: vitest
    name: msf WI-23-T05
- id: WI-23-T06
  requirements: *id001
  kind: manual
- id: WI-23-T07
  requirements: *id001
  kind: integration
  path: ../../../../packages/db/src/entity-types.test.ts
  selector:
    runner: vitest
    name: msf WI-23-T07
evidence:
  - scenarios: [WI-23-T01, WI-23-T02, WI-23-T03, WI-23-T04, WI-23-T05]
    revision: "1a1c419c8d7b9195a991405a0029310ae1b5e33b"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16 with PostGIS installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-23')"
    limitations: "Local run on a freshly migrated test database (346 tests passed, with lint, typecheck, the documentation check, and a console production build); only documentation changed between that run and this revision. Postgres 16 here, 17 in CI and on Neon. Not yet run in CI or deployed. The database scenarios use fixture layers, not the shipped ones; the shipped layers are checked for validity and resolution. WI-23-T06 remains the owner's manual check."
  - scenarios: [WI-23-T01, WI-23-T02, WI-23-T03, WI-23-T04, WI-23-T05, WI-23-T07]
    revision: "def619ff81ad341b5c95c7b3aa62d05ba4a9fcc3"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-23')"
    limitations: "Local run of the whole suite at this revision after the review fixes (362 tests passed, with lint, typecheck, and a console production build). Postgres 16 here, 17 in CI and on Neon. Not run on Neon. The database scenarios use fixture layers, not the shipped ones. WI-23-T06 remains the owner's manual check."
  - scenarios: [WI-23-T07]
    revision: "27dfdcc8eb5c43dc84442e49a17c4d039012b4cb"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-23')"
    limitations: "Local run of the whole suite at this revision after CodeRabbit's second review (368 tests passed, with lint and typecheck). Postgres 16 here, 17 in CI and on Neon. Not run on Neon."
  - scenarios: [WI-23-T07]
    revision: "baa851b15fbf72079a0fe92c535a68ffe3f1eaa8"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-23')"
    limitations: "Local run of the whole suite at this revision (370 tests passed, with lint and typecheck). The new check on a sighting under an unapproved general type failed before the change. Postgres 16 here, 17 in CI and on Neon. Not run on Neon."
---

# WI-23: Entity types inherit fields from industry layers and tenant layers

## Current state

- **Blockers:** None.
- **Next action:** Get the PG-08 pull request through CI and the adversarial review, then record evidence at its merge commit. WI-23-T06 is the owner's manual check.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Admins add or change industry layers by pull request; operators edit a tenant's layer and upgrade its pin; Discovery writes typed entities. Implemented by Claude; reviewed by the owner.

## What

Delivers REQ-028: the layer format and its validator, resolution to a zod schema, the `entity_schema` contract kind, `entity_type` and `attributes` on organizations, people, and leads in the PG-08 migration, validated attribute writes with field provenance, pin upgrades with a list of records that would fail, and a console editor for the tenant layer. Ships the first industry layers for the current tenants: weddings (business, venue, planner, photographer), business services targets for the agency tenant, and automotive retail (dealer group, franchised dealer, independent dealer), including role taxonomies. Excludes editing industry layers in the console.

## When

After PG-02 merges and before WI-21 and WI-06, which use entity types and role taxonomies.

## Where

- Layer files in `packages/core/entity-types/`, listed in `packages/core/src/entity-types/registry.ts`; the format in `layer.ts`; resolution, attribute checks, and title mapping in `resolve.ts`.
- The `entity_schema` contract kind and AudienceSpec's `targetEntityType` in `packages/core/src/contracts/`.
- `packages/db/src/repositories/entity-types.ts` (active version, preview, approval rules, attribute writes), used by `contracts.ts`, `entities.ts`, `people.ts`, and `employments.ts`. Columns come from migration 0005.
- The preview, resolved type, and editor on the contract page under `apps/web/app/(console)/tenants/[tenantId]/contracts/`.

## How

Follow the design's entity types section. Resolution order is base, industry ancestors from the root down, then the tenant layer. Layer files are validated by a schema in CI, so a broken layer fails the build.

## Testing

### WI-23-T01: Layers resolve in order with tenant changes applied

- **Preconditions/input:** `weddings.business`, `weddings.venue` inheriting from it, and a tenant layer that adds one field, hides one, and narrows an allowed-value list.
- **Action:** Resolve the tenant's venue type.
- **Expected result:** Inherited, added, hidden, and narrowed fields appear as specified; resolving twice gives the same schema.
- **Implementation/location:** Vitest. Selector name: `msf WI-23-T01`.

### WI-23-T02: Invalid layers are rejected

- **Preconditions/input:** Layers that change a field's type, override a base field, and form an inheritance cycle.
- **Action:** Validate each.
- **Expected result:** Each is rejected with a specific error; nothing is stored.
- **Implementation/location:** Vitest. Selector name: `msf WI-23-T02`.

### WI-23-T03: Attribute writes are validated, sourced, and tenant-scoped

- **Preconditions/input:** Two tenants pinned to different venue layers.
- **Action:** Write a venue with a valid attribute, an unknown attribute, and a sourceless attribute, then read across tenants.
- **Expected result:** The valid one is stored with provenance as `attributes.<key>`; the other two are rejected with field errors; the cross-tenant read fails.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-23-T03`.

### WI-23-T04: An industry change waits for an explicit upgrade

- **Preconditions/input:** A tenant pinned to `weddings.venue` version 1 with stored records, and version 2 making a new field required.
- **Action:** Publish version 2 and a new version of its parent `weddings.business`, write a record, then preview and apply the upgrade.
- **Expected result:** Writes still validate against version 1 and its pinned parent, also while a draft naming version 2 is saved; the preview lists records missing the new field; approving with any count other than the one the preview shows is refused, a larger one included; approving with it moves the pin and writes an event, after which new records need the field and the stored ones can still be filled in.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-23-T04`.

### WI-23-T05: An upgrade that drops a targeted role is blocked

- **Preconditions/input:** A tenant pinned to an automotive type at version 1, an AudienceSpec targeting "Internet Sales Manager", a version 2 that removes that role, and a version 3 that keeps it.
- **Action:** Preview and apply the upgrade to version 2, then to version 3.
- **Expected result:** The version 2 preview lists the AudienceSpec and the upgrade is refused with the pin unchanged; the version 3 upgrade applies.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-23-T05`.

### WI-23-T06: The tenant-layer editor works by keyboard

- **Preconditions/input:** The tenant-layer editor for a venue type.
- **Action:** Use only the keyboard to add a field, hide an inherited one, and preview an upgrade.
- **Expected result:** Every control is reachable with visible focus and readable contrast. Mobile layout is excluded for the internal console.
- **Implementation/location:** Manual check by the owner.

### WI-23-T07: A record moves to a more specific type only by an operator's decision

- **Preconditions/input:** A tenant with approved `weddings.business` and `weddings.venue` types, the venue type requiring a capacity, and an organization stored as a business.
- **Action:** Write the same organization as a venue, edit it to a venue as an agent, merge the queued item as an operator, then write it again as a venue and as a business. Separately, move a business record that lacks the capacity, as an operator.
- **Expected result:** The venue sighting is queued and the agent's edit refused, both leaving the type unchanged. The operator's merge makes the record a venue with its earlier attributes kept. Later sightings of either type merge and it stays a venue; it cannot move back or to an unrelated type. A record that does not fit the new type is not moved until the missing field is given. A sighting under the more general type applies the values the stored type can hold and keeps the others as sourced values only, a value the general type itself refuses is still an error, and an edit that names no attribute still changes the name it gives. A queued candidate whose type the tenant has not approved cannot be merged until the type is approved. A sighting under a more general type the tenant has not approved is refused and stores nothing, also when it matches a stored record of an approved, more specific type.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-23-T07`.

## Delivery

- **Implementation:** Implemented in the PG-08 pull request. Delivery group: PG-08.
- **Pull request:** https://github.com/videofactsai/marketing-agents/pull/4
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** The platform and prospect-discovery feature entries describe what is implemented.
- **Database changes:** Recorded on WI-21, which shares migration 0005.
- **Remaining limitations:** Industry layers change only by pull request, and a published version is never edited or removed. The first layers' fields, role titles, and fit criteria were drafted from model knowledge of each industry and should be corrected by new versions once discovery shows what sources actually publish. The tenant-layer editor is the contract form: inherited fields are hidden or required with checkboxes, while added fields and value changes are edited as JSON. Fit criteria are resolved and stored but nothing scores with them until WI-07. An upgrade lists at most the first 100 records that do not fit. An audience that lists roles must name the entity type they belong to: one saved with roles and no target type is refused on its next save until a target type is chosen in the form. No such audience exists before first deployment, so there is nothing to migrate. No expression indexes on attributes yet. Two races found by Copilot's review of 2026-12-25 are closed without a committed test, since each needs two transactions interleaved: the ancestry of two types is read under the entity-type lock that an approval takes exclusively, and a role being written holds its organization's row so a move to a more specific type re-reads it.
- **From the PR 4 adversarial review:** fixed here: a child layer that repeats an inherited field no longer drops what the parent requires (L1), a required field named like an Object method is reported missing (L2), the acknowledged count must equal the current one (L3), and a record can move to a type that inherits from its own by an operator's decision (M7). Still open: the acknowledged count is still a number the browser sends, where a token issued by the preview would be stronger. Approval cannot be withdrawn, and going back to an older version means saving it again as a new one. The upgrade preview loads every record of the type, and approval does so while holding the tenant's exclusive type lock, which is fine at today's sizes only (L13). A queued organization of a more specific type is asked about again on each sighting until an operator answers.
