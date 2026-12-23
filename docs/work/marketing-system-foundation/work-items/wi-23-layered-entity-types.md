---
id: WI-23
title: Entity types inherit fields from industry layers and tenant layers
status: planned
tier: mvp
owner: unassigned
delivery_group: PG-03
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
  selector:
    runner: vitest
    name: msf WI-23-T01
- id: WI-23-T02
  requirements: *id001
  kind: unit
  selector:
    runner: vitest
    name: msf WI-23-T02
- id: WI-23-T03
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-23-T03
- id: WI-23-T04
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-23-T04
- id: WI-23-T05
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-23-T05
- id: WI-23-T06
  requirements: *id001
  kind: manual
evidence: []
---

# WI-23: Entity types inherit fields from industry layers and tenant layers

## Current state

- **Blockers:** None. Starts once PG-02 merges.
- **Next action:** Read the required reading, then write WI-23-T01 for layer resolution.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Admins add or change industry layers by pull request; operators edit a tenant's layer and upgrade its pin; Discovery writes typed entities. Owner unassigned.

## What

Delivers REQ-028: the layer format and its validator, resolution to a zod schema, the `entity_schema` contract kind, `entity_type` and `attributes` on organizations, people, and leads in the PG-03 migration, validated attribute writes with field provenance, pin upgrades with a list of records that would fail, and a console editor for the tenant layer. Ships the first industry layers for the current tenants: weddings (business, venue, planner, photographer), business services targets for the agency tenant, and automotive retail (dealer group, franchised dealer, independent dealer), including role taxonomies. Excludes editing industry layers in the console.

## When

After PG-02 merges and before WI-21 and WI-06, which use entity types and role taxonomies.

## Where

Planned: `packages/core/entity-types/` (layer files and resolver), `packages/core/src/contracts/` (`entity_schema` kind, AudienceSpec target type), the PG-03 migration in `packages/db/migrations/`, `packages/db/src/repositories/entities.ts`, and a tenant-layer editor under `apps/web/app/(console)/`.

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
- **Expected result:** Writes still validate against version 1 and its pinned parent; the preview lists records missing the new field; applying moves the pin and writes an event.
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

## Delivery

- **Implementation:** Not started. Delivery group: PG-03.
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the platform and prospect-discovery feature entries when delivered.
- **Remaining limitations:** Industry layers change only by pull request.
