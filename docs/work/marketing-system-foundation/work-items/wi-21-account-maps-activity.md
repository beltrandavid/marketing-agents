---
id: WI-21
title: Account maps show each organization's people by role, with active status
status: in-progress
tier: mvp
owner: claude
delivery_group: PG-08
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
  path: ../../../../packages/db/src/account-maps.test.ts
  selector:
    runner: vitest
    name: msf WI-21-T01
- id: WI-21-T02
  requirements:
  - REQ-025
  kind: unit
  path: ../../../../packages/core/src/entity-types/entity-types.test.ts
  selector:
    runner: vitest
    name: msf WI-21-T02
- id: WI-21-T03
  requirements:
  - REQ-026
  kind: unit
  path: ../../../../packages/core/src/entities/status.test.ts
  selector:
    runner: vitest
    name: msf WI-21-T03
- id: WI-21-T04
  requirements: *id001
  kind: integration
  path: ../../../../packages/db/src/account-maps.test.ts
  selector:
    runner: vitest
    name: msf WI-21-T04
- id: WI-21-T05
  requirements:
  - REQ-026
  kind: integration
  path: ../../../../packages/db/src/account-maps.test.ts
  selector:
    runner: vitest
    name: msf WI-21-T05
- id: WI-21-T06
  requirements:
  - REQ-026
  kind: integration
  path: ../../../../packages/db/src/account-maps.test.ts
  selector:
    runner: vitest
    name: msf WI-21-T06
- id: WI-21-T07
  requirements:
  - REQ-025
  kind: manual
- id: WI-21-T08
  requirements:
  - REQ-026
  kind: integration
  path: ../../../../packages/db/src/migrations.test.ts
  selector:
    runner: vitest
    name: msf WI-21-T08
evidence:
  - scenarios: [WI-21-T01, WI-21-T02, WI-21-T03, WI-21-T04, WI-21-T05, WI-21-T06]
    revision: "1a1c419c8d7b9195a991405a0029310ae1b5e33b"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16 with PostGIS installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-21')"
    limitations: "Local run on a freshly migrated test database (346 tests passed, with lint, typecheck, the documentation check, and a console production build); only documentation changed between that run and this revision. Postgres 16 here, 17 in CI and on Neon. Not yet run in CI or deployed. Migrations 0005 and 0006 were also applied on top of a database at migration 0004 holding existing rows. The console pages were tried in a headless browser by the implementer; WI-21-T07 remains the owner's manual check."
  - scenarios: [WI-21-T01, WI-21-T02, WI-21-T03, WI-21-T04, WI-21-T05, WI-21-T06, WI-21-T08]
    revision: "def619ff81ad341b5c95c7b3aa62d05ba4a9fcc3"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-21')"
    limitations: "Local run of the whole suite at this revision after the review fixes (362 tests passed, with lint, typecheck, and a console production build). Postgres 16 here, 17 in CI and on Neon. Not run on Neon. WI-21-T08 migrates as a non-superuser owner on stock Postgres, which is expected to match Neon but is not Neon. WI-21-T07 remains the owner's manual check."
  - scenarios: [WI-21-T04, WI-21-T06]
    revision: "65acc0c4f84d7e970580704c680221d249c32008"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-21')"
    limitations: "Local run of the whole suite at this revision after the second review pass (363 tests passed, with lint and typecheck). The three new checks (a shared main line after an erasure, a reordered page while a question is open, a bare name) failed against the previous revision's code. Postgres 16 here, 17 in CI and on Neon. Not run on Neon."
  - scenarios: [WI-21-T04, WI-21-T06, WI-21-T08]
    revision: "27dfdcc8eb5c43dc84442e49a17c4d039012b4cb"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-21')"
    limitations: "Local run of the whole suite at this revision after CodeRabbit's second review (368 tests passed, with lint and typecheck). Postgres 16 here, 17 in CI and on Neon. Not run on Neon. Migration 0008 is applied from scratch by every test run, including as a non-superuser owner in WI-21-T08. The sweep's handling of a failing tenant was checked by hand and has no committed test."
  - scenarios: [WI-21-T06, WI-21-T08]
    revision: "753e95ad74283c102748c544e321d17e211842e7"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-21')"
    limitations: "Local run of the whole suite at this revision (368 tests passed, with lint and typecheck). Migration 0009 is applied from scratch by every test run, including as a non-superuser owner in WI-21-T08; the new check failed with the address match removed. Postgres 16 here, 17 in CI and on Neon. Not run on Neon."
  - scenarios: [WI-21-T04]
    revision: "c1e15c8a8de3959670aa4be8c48f99380b1ee88b"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-21')"
    limitations: "Local run of the whole suite at this revision (369 tests passed, with lint and typecheck). The new father-and-son check failed before the change: the son was merged into the father. Postgres 16 here, 17 in CI and on Neon. Not run on Neon."
  - scenarios: [WI-21-T04]
    revision: "3b634bbb86a775bdca367c6e4b6c7f1425fcf297"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-21')"
    limitations: "Local run of the whole suite at this revision (371 tests passed, with lint and typecheck). The new check on a snapshot that lists two titles a person holds failed before the change. Two entries with the same name and the same title are still merged; see Remaining limitations. Postgres 16 here, 17 in CI and on Neon. Not run on Neon."
  - scenarios: [WI-21-T06, WI-21-T08]
    revision: "186d0fddc1cff50a0953f05a3211e5cb159fd814"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-21')"
    limitations: "Local run of the whole suite at this revision (372 tests passed, with lint, typecheck, the documentation check, the schema drift check, and a console production build). Migration 0010 is applied from scratch by every test run, including as a non-superuser owner in WI-21-T08. The new erased-name check failed with the marker comparison turned off. Postgres 16 here, 17 in CI and on Neon. Not run on Neon. The key came from a test constant; no deployment has ERASURE_MARKER_KEY set yet."
  - scenarios: [WI-21-T06, WI-21-T08]
    revision: "43be0cb5030a5cd6c4e653d6158564fc87db32ee"
    date: "2026-12-23"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-21')"
    limitations: "Local run of the whole suite at this revision (375 tests passed, with lint, typecheck, the documentation check, and the schema drift check). The three new checks (a second key, a merged nickname, the plain person insert) each failed before the change. Migration 0011 is applied from scratch by every test run, including as a non-superuser owner in WI-21-T08. The worker's start-up check was tried by hand on a scratch database with no committed test: it started with the first key, stopped with the mismatch error under a second key, started again with the first, and stopped with a configuration error with no key. Postgres 16 here, 17 in CI and on Neon. Not run on Neon."
  - scenarios: [WI-21-T06]
    revision: "c3467f0fdc2b81801b20c7ee95c0da3964a69b0f"
    date: "2026-12-25"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test (selectors 'msf WI-21')"
    limitations: "Local run of the whole suite at this revision (375 tests passed, with lint, typecheck, and the documentation check). The new check, an organization id in capitals given to createPerson, failed before the change. Postgres 16 here, 17 in CI and on Neon. Not run on Neon."
  - scenarios: [WI-21-T04, WI-21-T06, WI-21-T08]
    revision: "067778283943e3485b432e43d5c8ea78062d5861"
    date: "2026-12-25"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test"
    limitations: "Local run of the whole suite at this revision (388 tests passed, with lint, typecheck, the documentation check, the schema drift check, and a console production build). The eight new checks for Copilot's findings each failed before the change. The two lock changes (a role holding its organization's row, type ancestry read under the entity-type lock) have no test of their own. Postgres 16 here, 17 in CI and on Neon. Not run on Neon."
  - scenarios: [WI-21-T06]
    revision: "e1a03517c4a16d97865466c406f74f40fb86cf3d"
    date: "2026-12-25"
    environment: "Local container, Node 22.24.0, Postgres 16.16 with PostGIS 3.4 installed from apt"
    result: pass
    source: "npm run test"
    limitations: "Local run of the whole suite at this revision (391 tests passed, with lint, typecheck, the documentation check, and the schema drift check). The three new checks (a stored colleague of the same name and title after a rejection, a mailbox a colleague is also listed with, the same while the colleague waits in the queue) each failed before the change, and the check for an email first stored on the organization was changed to expect it to stay the organization's until the erasure. The row lock on the person while a listed address is recorded has no test of its own. No migration in this change. Postgres 16 here, 17 in CI and on Neon. Not run on Neon."
---

# WI-21: Account maps show each organization's people by role, with active status

## Current state

- **Blockers:** None.
- **Next action:** Get the PG-08 pull request through CI and the adversarial review, then record evidence at its merge commit. WI-21-T07 is the owner's manual check.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Operators read account maps in the console; Discovery writes roles, relationships, and statuses through entity services. Implemented by Claude; reviewed by the owner.

## What

Delivers REQ-025 and REQ-026: one additive migration with Employment, OrganizationRelationship, organization address, point, and status, contact-point deliverability, person review items, and the Score table; repository functions for them with tenant scoping and provenance; deterministic status rules; an account-map query and console view for one organization or a group of related ones. Role taxonomies come from the entity types in WI-23. Also owns the daily expiry sweep and person deletion. Excludes re-verification scheduling beyond an operator re-running discovery for an organization, and any industry-specific role names in shared code.

## When

After PG-02 merges and before WI-06 writes people, so discovery writes the new shape from the start.

## Where

- Migrations `packages/db/migrations/0005_account_maps_entity_types_cost_stops.sql` (tables and columns) and `0006_contract_immutability_and_erasure.sql` (the ledger exception and `erase_person`), with `packages/db/src/schema.ts`.
- Rules without a database: `packages/core/src/entities/status.ts` (role, deliverability, and organization status) and `people.ts` (name matching).
- Repositories in `packages/db/src/repositories/`: `employments.ts` (roles, observations, roster snapshots, the sweep), `people.ts` (matching, review, erasure), `account-map.ts` (relationships, organization status, the map query), `scores.ts`, and the contact-point deliverability functions in `entities.ts`.
- The daily sweep workflow in `apps/worker/src/workflows/role-status-sweep.ts`.
- Console pages under `apps/web/app/(console)/tenants/[tenantId]/organizations/`.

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
- **Expected result:** One person with two Employment rows and both provenance entries; the name variant lands in person review; status change events are written. The same name with a different email at the same organization also goes to review, and only an operator can resolve a review item. The same name with a main line listed at two rooftops is asked about at the second one, and so is the same name with another email of its own or another profile on the same social network; a profile on another network merges. An entry written again merges when its title is another spelling of the stored role.
- **Also covered:** After a second person of the same name is created at another organization, each page's sighting merges into the person who works there, three crawls of one page leave one open item, a rejection is remembered, and the roster snapshot marks neither a recognized person nor one waiting in review as departed. One snapshot that lists a name twice under different titles queues the second entry, and a changed page that lists that entry first waits on the same item instead of merging; a bare name with no role or address shares an open item but an answer about it is not applied to the next one; a person stored after a question was asked is added to it when the candidate is seen again; a title its holder left does not settle which of two same-named people an entry is; two people sharing a team mailbox are not merged; a name with and without an honorific or a credential is one person. A father and son whose names differ only by "Jr." are queued and never merged, whichever the page lists first and also when the suffixed name's own email appears under the bare name, and each is recognized under his own name once an operator says they are two people; two entries of one name in one snapshot that both list the main line are queued like two entries without it. A snapshot that lists two titles one stored person already holds queues the second entry as well, writing an entry again does not, and an operator's answer that it is one person holds for later snapshots; a one-word name and the same name with "Jr." are queued.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-21-T04`.

### WI-21-T05: The expiry sweep stores unknown and writes events

- **Preconditions/input:** An active role last verified 89 days ago under a 90-day window, and no new observation.
- **Action:** Advance the clock two days and run the sweep twice.
- **Expected result:** The stored status is unknown and one `employment.status_changed` event exists; the second run changes nothing. In the worker, a tick that runs late decides with the time it runs at, so it does not bring back a role a newer run expired.
- **Implementation/location:** Vitest against local Postgres with an injected clock. Selector name: `msf WI-21-T05`.

### WI-21-T06: Deleting a person keeps only the opt-out

- **Preconditions/input:** A person with two roles, two contact points, provenance rows, a fit score, and one suppression.
- **Action:** Process a deletion request.
- **Expected result:** The person, roles, leads, provenance, queued reviews, and scores are gone; each contact point keeps only its channel and normalized value, permits no use, and has an opt-out; consent and suppression records keep their decisions with evidence blanked; a send to that address is still refused for every purpose; no event in the tenant holds the name or an address; writing the person's own email again stores nothing. A queued candidate with the person's name or a shortened form of it, or one listed under a nickname with the person's email, is removed even when its item does not name them, a question about someone else stays, and the next sighting asks again. Colleagues who list a main line the erased person held are still recognized, a new hire listing it is stored, the roster snapshot marks none of them departed, and the line stays erased and opted out. Afterwards a consent grant on the address is refused, a later revocation or suppression is stored without its evidence, a late deliverability result changes nothing, and a second request reports that the person was already erased. An erasure that starts while another writer holds one of the addresses waits, then removes what that writer stored. The erasure leaves keyed hashes of the name for each organization the person had a role at and for no organization, and nothing else that names them. The same name listed there again with no address, a shortened form of it, and a bare candidate with no role are queued for an operator with the reason `erased_name` and not stored; a different first name at that organization and the same name at another organization are stored as usual. When the operator rejects the item, its copy of the candidate is blanked, a later sighting of that entry stores nothing, and no event holds the name. When the operator says it is someone else, that person is stored, the same entry merges on later crawls, a new title under their own email merges, and a new title by name alone is asked about. A database handle opened without the key, or with a key other than the one the database was first used with, refuses to write or erase a person. A nickname an operator merged into the erased person is remembered like their name, and a queued candidate under it is removed. The plain person insert refuses a name that matches a marker, and so does a role write for a stored namesake with no role at that organization. An email of the person's own first stored on the organization is erased with them, and a team mailbox is not. When a colleague of another name is listed with that email too, stored or waiting for an operator, it stays the organization's, the colleague's entry still merges, and the question about a waiting colleague stays; it is erased with the last person listed with it. After a rejection the same entry is not asked about again whatever address it lists, while a stored colleague of the same name and title still merges, with or without their own email, and the roster snapshot does not mark them departed. Outside the erasure function the ledgers still reject every update and delete.
- **Implementation/location:** Vitest against local Postgres. Selector name: `msf WI-21-T06`.

### WI-21-T07: The account map works by keyboard

- **Preconditions/input:** The account-map page with a dealer group loaded.
- **Action:** Use only the keyboard to expand rooftops, filter by decision role, and open a contact.
- **Expected result:** Every control is reachable with visible focus and readable contrast. Mobile layout is excluded, as the kickoff's accessibility constraint allows for the internal console.
- **Implementation/location:** Manual check by the owner.

### WI-21-T08: Migrations and erasure work for database roles that are not superusers

- **Preconditions/input:** A fresh database owned by a role that is not a superuser, with PostGIS installed for it, and a second role that owns nothing and is granted table rights and `EXECUTE` on `erase_person`.
- **Action:** Run every migration as the owner; erase a person as the owner and as the second role; try to change the ledgers by hand as the second role with the erasure marker set; run the name backfill of migration 0007 over rows with stale keys.
- **Expected result:** The migrations apply. Both roles can erase through the function, the marker does not outlive the call, and the second role's hand-made changes are refused as append-only. The backfill gives every name the same keys as the application's own rules.
- **Implementation/location:** Vitest against local Postgres, creating its own roles and database. Selector name: `msf WI-21-T08`.

## Delivery

- **Implementation:** Implemented in the PG-08 pull request. Delivery group: PG-08.
- **Pull request:** https://github.com/videofactsai/marketing-agents/pull/4
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** The platform and prospect-discovery feature entries describe what is implemented.
- **Review changes to the migrations:** Migration 0006 was edited once before merge, because as first written it could not be applied by a role that is not a superuser (the hosted database gives none) and no later migration can repair one that does not apply. Migrations 0008 and 0009 each replace `erase_person` once more, so it also deletes queued candidates who share the person's name (0008) or list one of their addresses under another name (0009); neither changes or scans a table. Everything else from review is in migration 0007: `erase_person` locks the person's contact points, roles, and leads first and clears deliverability; the `contact_points_erased` check requires that; `entity_review_items` gains a nullable `candidate_key` with an index; and `people.normalized_name` and `match_key` are computed again under the current name rules. One function replaced, one check swapped, one nullable column and index added, two updates over tables that are empty or small before first deployment; no rewrite, brief locks, fixed forward by a new migration. Ran locally only, including as a non-superuser owner (WI-21-T08). Not yet run on Neon: run all migrations against a Neon branch before the first deployment.
- **Database changes:** Migration 0005 adds six tables and nullable or defaulted columns; constant defaults do not rewrite tables. It backfills `people.normalized_name` and `match_key`, sets a $100 cap on tenants that had none, and fills `cost_entries.tool` through a default it then drops, because that ledger rejects updates. New checks, foreign keys, and indexes scan tables that are empty or small before first deployment; locks are brief, with a 2 second lock timeout and a 30 second statement timeout. Migration 0006 creates functions and triggers only. Migration 0010 adds one empty table, `erased_person_markers`, with a unique index and a foreign key to tenants; it rewrites nothing, takes a brief lock on tenants, and does not change `erase_person`. Migration 0011 adds one empty single-row table, `erasure_key_check`, with no foreign key. All are fixed forward by a new migration. Ran locally: applied from scratch by every test run, and applied on top of a database at migration 0004 holding a tenant without a cap, two people, a cost entry, and a contract. Not yet run on Neon.
- **Remaining limitations:** Scheduled re-crawls of sources are not part of this item; the expiry sweep is. The account map shows the stored status, which the daily sweep keeps current, so a role can read as active for up to a day after its window passes. Name matching recognizes a shortened first name but not a nickname ("Bob" and "Robert"), and compares Latin-script names; such pairs are created as two people rather than queued. The console lists organizations and maps but has no screen yet for resolving queued people or organizations; the repository functions exist and WI-07 adds the review screens. Erasure covers one person in one tenant; removing a whole tenant's data is not built. The erasure exception is guarded by a marker that the table owner can set by hand until the apps stop connecting as the owner (see WI-04). Erasing is limited to admins in the console.
- **Decided by the owner on 2026-12-23 (adversarial review H2, choice 6):** an erased person is remembered by keyed hashes of their name, and a candidate who matches goes to an operator. Built in this item (migration 0010, `ERASURE_MARKER_KEY`). What it does not cover: the markers are per organization, so the same person listed at an organization they had no role at is stored (a candidate with no role is compared across the tenant); a nickname is not recognized ("Bob" for an erased "Robert"), as in name matching; an erasure run by calling `erase_person` in SQL leaves no markers, only `erasePerson` does; if the key is lost or changed the existing markers match nothing and cannot be rebuilt; an open `erased_name` item holds the candidate's name and addresses until an operator answers, and there is no console screen for answering yet (WI-07); a candidate confirmed to be the erased person may list an address that was not known at the erasure, and that address is not opted out; a bare name with no role is asked about at every sighting, since an answer about a bare name is never carried over; the number of marker rows shows the length of a first name; markers are never removed, so a person who asks to be listed again is stored by an operator answering the question, after which that entry is not asked about. The worker and the console must be given the same key before the first deployment. From the adversarial review of this change (N8 to N10), fixed: a process holding a different key is refused instead of storing an erased person again (migration 0011, `erasure_key_check`); the markers cover every name in the person's provenance, so a nickname an operator merged in is remembered; and `createPerson` refuses a name that matches a marker, whichever spelling of the organization id it is given (CodeRabbit, 2026-12-25: an id in capitals named the same row and missed the marker). Left as they are: the key check compares processes with whichever used the database first, so if that one held the wrong key before anyone was erased the row in `erasure_key_check` is deleted by hand; the console checks its key at its first person write, not at start-up; a name that was only ever on a contact point or in an event payload is not marked.
- **From the PR 4 adversarial review, still open:** a main line that was stored as a sales representative's own number is erased with them, so it stays opted out and the organization's later write of that line gets the erased row back (L6); colleagues listed with it are stored as usual (N1, fixed). A person whose only stored address was a phone number was stored again by the next crawl, like one found under a new email (H2); the markers above now send them to an operator. Copies outside the function's reach are not erased: `runs.partial_results` and step outputs that DBOS checkpoints (L7); queued candidates are now removed by name (migration 0008) and by address (migration 0009). That removal also forgets an operator's rejection of another candidate with the same name: on the next crawl that candidate is asked about again, or stored as new if the erased person was the only one of that name, which is not what the comment in migration 0008 says (N5). When an open review item is reused, the later sighting's source and retrieval time are not kept, so a role created when the item is resolved dates from the first sighting and can read as unknown sooner than it should; the next crawl corrects it. If one tenant's sweep step fails all its attempts, the other tenants are still swept and the run fails; this was checked by hand, not by a committed test, because the retries take 30 seconds. `sweepRoleStatus` fails with a bare TypeError for a tenant id that does not exist. Two sweeps of one tenant that overlap are not serialized: the one that read its clock first can return to active a role the other just expired, if that role's last listing falls between their two cutoffs, which are as far apart as the two clock reads (seconds as a rule, longer if the first sweep stalls); the next sweep expires it again. Two people of one name listed under the same title at one organization, with no email of their own to tell them apart, are merged: `writePerson` cannot tell a second such entry from the same entry written again after a retry, because a page entry has no identity yet. The extractor has to supply one, which WI-06 now carries as a task to do before the first roster crawl. Entries are also written one at a time, so when a second person of a stored person's name joins a page under a new title and is listed first, that entry is merged into the stored person and the question is asked about the stored person's own entry; answering "new person" then leaves the long-standing record with the newcomer's role (N7). WI-06 carries the remedy: look for repeated names in a snapshot before writing any of its entries. After an operator answers that two entries of one name on a page are one person, a later snapshot that lists them in the other order asks once more, since the answer is kept under the entry that was asked about. A name written "Koons, Jim Jr." is read with the suffix inside the name, so it goes to review instead of matching "Jim Koons Jr."; fixing it changes the stored normalized name and needs a new backfill migration. Erasure works on one person in one tenant, found from their row in an account map; there is no lookup by address or across tenants. Approving an entity type and recording a roster snapshot take their locks in opposite orders and could deadlock; Postgres aborts one and neither retries (L9, read and not reproduced). Organization review items are not yet keyed like person items, so an unresolved organization candidate is queued again on each sighting.
- **From Copilot's review of 2026-12-25:** fixed in this item, each with a check that failed first: `recordRole` gave a stored namesake a role at the organization a person of that name was erased from; an email of the person's own first stored on the organization was not theirs and so was missed by their erasure; the same name with a group's main line merged across rooftops and despite a different email of its own; a different profile on the same social network did not send a namesake to review; an entry written again was asked about when its title was another spelling of the stored role; a queued candidate under a name an operator had merged into the erased person outlived the erasure; the remembered rejection was a hash over the candidate's addresses as well, which REQ-026 does not allow, and is now over the name, organization, title, and generation only; a score could be dated in the future. Also changed without a test, because each is a race between two transactions: a role holds its organization's row while it is written, so a move to a more specific type cannot pass it by, and the ancestry of two entity types is read under the entity-type lock. Logged, not built: the organization directory shows the first 500 organizations with no search or next page; a person stored with no role is not on any account map, so the console has no control to erase them (the repository call works; WI-07 adds a people list); a queued candidate under a nickname who lists only a phone, postal address, or team mailbox the erased person held is not removed, because colleagues list those too and removing by them would drop their questions (the choice recorded with finding N1); a rejected candidate with no organization is asked about again at every sighting; after a rejection, a namesake later hired into the same title at that organization is not stored and nobody is asked. Nothing removes a rejected item today except the erasure of someone of that name; a control to reopen one belongs with the review queue in WI-07.
- **From the adversarial re-check of 2026-12-25 (N11, N12):** both came from the fixes above and are fixed in this item, each with a check that failed first. The remembered rejection was looked up for every entry of that name and title, so a stored colleague of the same name and title was returned as `rejected` on every crawl and the roster snapshot marked them departed; it is now read only for a candidate who is asked about as possibly the erased person. An email of one's own that the organization listed first became the first staff member's when they were written with it, so a colleague listed with the same mailbox went to review, and erasing the first erased the business's mailbox and refused the colleague afterwards; the address now stays the organization's, each person's sources say they were listed with it, and the erasure takes it only when nobody of another name was. What remains: an address only one stored person was listed with is erased with them even when it is in fact the business's mailbox, and the organization's later write gets the erased row back (as L6); an address first stored on a person, because their card was crawled before the contact page, is theirs, and a colleague listed with it goes to review as before; a direct SQL call to `erase_person` does not take such an address, as it leaves no markers either; an erased person listed again with no address, under a title a stored namesake holds, merges into the namesake (the same-name same-title limit carried to WI-06). Three low notes from the check of that fix are logged and not built, to be settled in WI-06 before the first roster crawl. N13: after a rejection, an entry of a stored namesake in that title with a new email of their own is returned as `rejected` with no question and no matched person, so the roster snapshot marks the namesake departed; before the hash dropped the address this entry was asked about. N14: a queued candidate whose name differs from the erased person's only by a generational suffix is read as the erased person when the erasure decides whether a listed address is shared, so a mailbox that "Jim Koons" and a waiting "Jim Koons Jr." both list is erased with the father and the son's next entry is refused. Read, not run: `writeContactPoint` for a person takes no people lock, so a listing it writes between the erasure's read of the listings and the function is deleted without the address being taken, or is missed as a second lister.
