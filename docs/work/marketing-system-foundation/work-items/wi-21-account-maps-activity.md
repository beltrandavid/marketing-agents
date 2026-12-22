---
id: WI-21
title: Account maps show each organization's people by role, with active status
status: planned
tier: mvp
owner: unassigned
delivery_group: PG-03
requirements: &id001
- REQ-025
- REQ-026
depends_on:
- WI-04
- WI-05
- WI-23
required_reading:
- ../kickoff.md#req-025-account-maps-show-who-holds-which-role-at-an-organization
- ../kickoff.md#req-026-contacts-roles-and-organizations-show-whether-they-are-still-active
- ../design.md#account-maps-activity-and-propensity-scores
- ../../../engineering/database.md
- ../sources/2026-12-20-agent-negotiator-design-fit.md#gaps-in-pr-2s-schema
tests:
- id: WI-21-T01
  requirements:
  - REQ-025
  kind: integration
  selector:
    runner: vitest
    name: msf WI-21-T01
- id: WI-21-T02
  requirements:
  - REQ-025
  kind: unit
  selector:
    runner: vitest
    name: msf WI-21-T02
- id: WI-21-T03
  requirements:
  - REQ-026
  kind: unit
  selector:
    runner: vitest
    name: msf WI-21-T03
- id: WI-21-T04
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-21-T04
- id: WI-21-T05
  requirements:
  - REQ-026
  kind: integration
  selector:
    runner: vitest
    name: msf WI-21-T05
- id: WI-21-T06
  requirements:
  - REQ-026
  kind: integration
  selector:
    runner: vitest
    name: msf WI-21-T06
- id: WI-21-T07
  requirements:
  - REQ-025
  kind: manual
evidence: []
---

# WI-21: Account maps show each organization's people by role, with active status

## Current state

- **Blockers:** None. Starts once PG-02 merges.
- **Next action:** Read the required reading, then write WI-21-T01 against the new migration.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Operators read account maps in the console; Discovery writes roles, relationships, and statuses through entity services. Owner unassigned.

## What

Delivers REQ-025 and REQ-026: one additive migration with Employment, OrganizationRelationship, organization address, point, and status, contact-point deliverability, person review items, and the Score table; repository functions for them with tenant scoping and provenance; deterministic status rules; an account-map query and console view for one organization or a group of related ones. Role taxonomies come from the entity types in WI-23. Also owns the daily expiry sweep and person deletion. Excludes re-verification scheduling beyond an operator re-running discovery for an organization, and any industry-specific role names in shared code.

## When

After PG-02 merges and before WI-06 writes people, so discovery writes the new shape from the start.

## Where

Planned: a new migration in `packages/db/migrations/`, `packages/db/src/schema.ts`, `packages/db/src/repositories/entities.ts`, `packages/core/src/contracts/` (AudienceSpec role selection), and an account-map page under `apps/web/app/(console)/`.

## How

Follow the design's account map section and the Database Guide. The migration is additive: PG-02's columns stay, and new code reads roles only from Employment. Status is a pure function of observations, the freshness window, and bounce events, so it is unit-testable. Status changes write events.

## Testing

### WI-21-T01: Account map lists decision makers across a dealer group

- **Preconditions/input:** A fixture group organization with two rooftops linked by `parent_of`, five people with mapped roles, one with an unmapped title.
- **Action:** Request the account map for the group.
- **Expected result:** Decision makers grouped per rooftop and at group level; the unmapped title shows its raw text with function unknown; another tenant's records never appear.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-21-T01`.

### WI-21-T02: Entity-type role taxonomies map titles without shared industry code

- **Preconditions/input:** An automotive entity type whose role taxonomy maps "General Sales Manager" and "Dealer Principal" to generic fields, and a wedding venue type with its own taxonomy.
- **Action:** Normalize titles under each spec.
- **Expected result:** Each title maps by its own type's taxonomy only; validation rejects a mapping to an unknown enum value and an AudienceSpec role missing from the taxonomy.
- **Implementation/location:** Vitest. Selector name: `msf WI-21-T02`.

### WI-21-T03: Status rules mark active, unknown, and departed

- **Preconditions/input:** Observations inside and outside a 90-day window, a newer staff-page snapshot without one person, a source listing the person at a second organization, and a bounce event.
- **Action:** Compute statuses.
- **Expected result:** Active, unknown, and departed as REQ-026 defines; the second organization adds a role without ending the first; the bounced address is not reachable; nothing becomes active without an observation in the window.
- **Implementation/location:** Vitest. Selector name: `msf WI-21-T03`.

### WI-21-T04: One person at two organizations goes to review and keeps both roles

- **Preconditions/input:** The same name and email seen at two rooftops from two sources, and a name variant with no shared contact point.
- **Action:** Write both.
- **Expected result:** One person with two Employment rows and both provenance entries; the name variant lands in person review; status change events are written.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-21-T04`.

### WI-21-T05: The expiry sweep stores unknown and writes events

- **Preconditions/input:** An active role last verified 89 days ago under a 90-day window, and no new observation.
- **Action:** Advance the clock two days and run the sweep twice.
- **Expected result:** The stored status is unknown and one `employment.status_changed` event exists; the second run changes nothing.
- **Implementation/location:** Vitest against local Postgres with an injected clock. Selector name: `msf WI-21-T05`.

### WI-21-T06: Deleting a person keeps only the opt-out

- **Preconditions/input:** A person with two roles, two contact points, provenance rows, a fit score, and one suppression.
- **Action:** Process a deletion request.
- **Expected result:** The person, roles, contact points, provenance, and scores are gone; the ledgers keep the normalized contact value and suppression; a send to that address is still refused; the event holds no personal data.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-21-T06`.

### WI-21-T07: The account map works by keyboard

- **Preconditions/input:** The account-map page with a dealer group loaded.
- **Action:** Use only the keyboard to expand rooftops, filter by decision role, and open a contact.
- **Expected result:** Every control is reachable with visible focus and readable contrast. Mobile layout is excluded, as the kickoff's accessibility constraint allows for the internal console.
- **Implementation/location:** Manual check by the owner.

## Delivery

- **Implementation:** Not started. Delivery group: PG-03.
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the prospect-discovery feature entry when delivered.
- **Remaining limitations:** Scheduled re-crawls of sources are not part of this item; the expiry sweep is.
