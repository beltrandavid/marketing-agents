# Feature Design and Contracts: Marketing System Foundation

Back to **Initiative Entry** (currently found at [README.md](README.md)); requirements are owned by **Feature Kickoff** (currently found at [kickoff.md](kickoff.md)).

## Orientation

The system is deterministic platform services with bounded agents on top, as described in the **Product Vision** (currently found at [docs/features/product-vision/README.md](../../features/product-vision/README.md)). This initiative builds the services and six agents needed for one closed loop. Everything here is proposed unless a work item records it as implemented; PG-01 is merged and PG-02 is in review.

Read by area:

- Platform work (WI-03 to WI-05, WI-09): Architecture and data flow, Contracts and integration, Failure and security, and the **Database Guide** (currently found at [docs/engineering/database.md](../../engineering/database.md)).
- Agent work (WI-06 to WI-08, WI-10 to WI-12): Architecture and data flow (agent runtime), Contracts and integration (agent boundaries), and Failure and security.

## Architecture and data flow

### Runtime components

- **Web (`apps/web`)** — Next.js operator console and API routes. Authenticated operators only. Never runs long jobs.
- **Worker (`apps/worker`)** — Node.js process that runs durable workflows (DBOS on the same Postgres) and agent loops (Claude Agent SDK). Each workflow step is idempotent and checkpointed, so a restart resumes rather than repeats.
- **Core (`packages/core`)** — shared schemas (zod) for contracts, configuration, and event types, used by both apps.
- **Postgres with PostGIS** — application data, append-only ledgers, and workflow system tables.

### The first loop

1. Operator creates a tenant and runs onboarding (WI-08): intake and site crawl produce draft contracts; the operator approves them.
2. Operator runs discovery for an approved AudienceSpec (WI-06, WI-07): plan, discover, resolve identity, research, score, review, export.
3. For a campaign, Creative drafts and the Compliance Reviewer checks first-touch emails (WI-10); the Conversation agent requests sends (WI-11).
4. The Action Gateway checks consent, budget, policy, approval, and idempotency, then sends through the email adapter or refuses (WI-09).
5. Replies and inbound form submissions come back as events; Conversation replies or hands off.
6. The Analyst reports weekly from queries (WI-12).

### Agent runtime

Agents run in the worker as bounded loops: one task, a fixed tool set, a step and cost budget, and structured output validated against a schema. Agents never get database or channel credentials. Their tools are narrow service calls (fetch a page through the crawler, write a finding with sources, request an action). Model choice is per agent, configured centrally; the default is the latest Claude model that fits the task's cost.

## Contracts and integration

The shared objects and their owners are defined in the Product Vision's Shared contracts table. This initiative implements BusinessProfile, BrandVoice, AudienceSpec, Offer, Campaign, Organization, Person, ContactPoint, Lead, Consent, Event, ActionRequest, Asset, and ResearchFinding, and, for account maps and propensity scores, Employment, OrganizationRelationship, Score, ExternalRef, and OutcomeSignal, and entity types built from industry and tenant layers. Experiment, Order, and Customer wait for deferred work.

Invariants every implementation keeps:

- Every record has `tenant_id`, `created_by` (agent and version, or operator), `created_at`, and `version`.
- External facts store source URL, retrieval time, and snapshot hash; model-derived fields store sources, confidence, and extractor version.
- Consent and Event are insert-only.
- An ActionRequest has an idempotency key unique per tenant; executing it twice is impossible.
- Events are named `<object>.<past-tense verb>`, for example `prospect.qualified`, `action.refused`, `touch.replied`.

### Account maps, activity, and propensity scores

PG-02's first migration gives a person one organization and a free-text title, organizations no location or status, contact points no deliverability, and a lead one score. PG-03 adds one new, additive migration (WI-21) rather than editing PG-02's. No data exists yet, so nothing is backfilled; `people.organization_id` and `people.role_title` stay until a later migration removes them, and new code reads roles only from Employment.

| Object | Shape | Owner |
| --- | --- | --- |
| Employment | person, organization, raw title, function, seniority, decision role, status (active, unknown, departed), first seen, last verified, ended at, provenance | Discovery |
| OrganizationRelationship | from organization, to organization, kind (for example `parent_of`, `franchise_of`), valid from and to, provenance | Discovery |
| Organization additions | address, `geography(Point)`, status (open, closed, unknown), last verified | Discovery |
| ContactPoint additions | deliverability status (unverified, valid, risky, invalid, bounced), last verified, verifier | Discovery; bounces recorded by the Gateway as events |
| Score | entity type and ID, scorer name, scorer version, value, confidence, feature breakdown, computed at | Scoring service |
| ExternalRef | source system, external ID, entity type and ID; unique per tenant, source system, and external ID | Import service |
| OutcomeSignal | append-only imported outcome: source system, external IDs, kind, amounts, occurred at, imported at, payload hash | Import service |

- The entity review queue also accepts `person`, for name variants and one person at two organizations.
- Function, seniority, and decision role are generic enums. The entity type's role taxonomy (see the next section) maps industry role names, such as general sales manager or dealer principal, onto them; an AudienceSpec only selects which of those roles it targets.
- Status is computed by code from observations and a per-tenant freshness window (REQ-026). Each change is an `employment.status_changed`, `contact_point.verified`, or `organization.status_changed` event. A daily DBOS workflow in the worker sweeps roles whose window has passed, stores the move to unknown, and writes the event; WI-21 owns it.
- A person's deletion request removes Employment, ContactPoint, field provenance, and Score rows for that person and writes a `person.deleted` event without personal data. The append-only consent and suppression ledgers keep the normalized contact value and the opt-out, which is the retention exception to the Database Guide's no-delete rule for ledgers. Notice is given by a privacy-notice link in first-touch copy, which the Compliance Reviewer checks (WI-10).
- A propensity scorer reads OutcomeSignal and market features and writes Score rows. The Lead score from WI-07 stays as it is; WI-07 also writes its fit score to Score so the two sit side by side.
- Relationships are explicit edge tables, queried with joins and recursive CTEs. A graph database can be fed later as a read-only projection from the event log if path queries need it.
- Agent Negotiator owns its operational dealership, representative, and negotiation records. It exports outcomes into OutcomeSignal through a validated file or API import, and its own `dealership_source_ref` can hold this system's organization IDs. The export format is agreed with that product's owners before WI-22 uses real data.

### Entity types from industry and tenant layers

Different clients need different fields on the organizations and people they target. A wedding photographer needs a venue's capacity and preferred-vendor list, and Agent Negotiator needs a dealership's brands and dealer group. These are handled as layered entity types, not as tables per client (WI-23).

- **Base fields** stay real columns: identity and merge keys, name, domain, location, status, provenance, and links to consent. No layer can change them, so isolation, merging, and the gateway's checks never depend on configuration.
- **Industry layers** are versioned JSON definitions kept in the repository under `packages/core/entity-types/` and reviewed by pull request. A layer has a key such as `weddings.venue`, an optional parent pinned to an exact version such as `weddings.business@2`, so publishing a new parent version never changes a child version already published, the entity it applies to (organization, person, or lead), field definitions (key, type, allowed values, required, description, whether evidence is required), a role taxonomy mapped to function, seniority, and decision role, and default fit criteria. Layers hold no tenant data.
- **Tenant layers** are a new contract kind, `entity_schema`, stored and versioned like the other contracts. Each pins an industry layer at a version and adds fields, hides inherited ones, marks fields required, or adjusts allowed values. It cannot change a field's type or a base field.
- **Resolution** walks base, industry ancestors from the root down, then the tenant layer, in that order, and compiles the result to a zod schema. Because every parent reference is pinned, a tenant's pin fixes its whole ancestry. It is deterministic and cached per pin and tenant-layer version.
- **Storage:** `organizations`, `people`, and `leads` gain `entity_type` and an `attributes` JSONB column validated against the resolved type. Field provenance rows name the field as `attributes.<key>`. A field that is filtered often gets an expression index in a later migration; that needs no change to the layers.
- **Upgrades:** moving a tenant's pin to a newer industry version validates stored records first and lists those that would fail, plus every AudienceSpec that targets a role missing from the new taxonomy. Those AudienceSpecs block the upgrade until they are edited; an upgrade that keeps every targeted role goes ahead. The upgrade is an operator action and an event.
- AudienceSpec names its target entity type, and its roles must exist in that type's taxonomy.

### Relation to the B2B lead generation specification

The historical spec's single "campaign" file is split here: seller facts go to BusinessProfile, buyer and target criteria to AudienceSpec, the proposed relationship to Offer, and run settings to Campaign. Its research workflow, evidence rules, ranking rubric, and acceptance tests remain the detailed source for WI-06 and WI-07.

## Failure and security

- **Tenant isolation:** enforced in the data-access layer and covered by tests for every repository function (WI-03).
- **Prompt injection:** fetched pages and inbound email are passed to agents as quoted data; agent tools cannot send, spend, or read other tenants, so injected instructions have nothing dangerous to call.
- **Runaway cost or loops:** per-run step and cost budgets, per-tenant caps, circuit breakers on repeated tool failures (WI-04).
- **Deliverability and legal:** outreach only from verified secondary domains with ramps, verification, bounce auto-pause, complaint suppression, and the consent gate (WI-09, WI-11). Legal rules are drafted from model knowledge and are verified before WI-09 merges.
- **Invented facts:** findings without evidence cannot be used in copy, and the reviewer compares claims to sources (WI-10).
- **Secrets:** server-side only, from environment variables validated at start-up; never logged.
- **Observability:** every agent step, tool call, cost, and gateway decision is an event; the console shows runs and refusals.

## Compatibility and rollout

New repository; no existing clients or data. Local development until each slice deploys to Vercel (console), Railway (worker), and Neon (Postgres). Migrations follow the Database Guide. The gateway starts in dry-run for every tenant; switching a tenant to live sending is an admin action recorded as an event.

### Delivery groups

The owner asked for fewer, larger pull requests to ship quickly. Groups are therefore shippable slices rather than one demanding item each, under the contract's local grouping rule.

- **PG-01** is the bootstrap. The verbatim import is in the repository's first commit, so this pull request shows only edits.
- **PG-02** combines tenancy, contracts, entity store, consent, events, cost metering, and the console: each is unusable without the others.
- **PG-03** (discovery) and **PG-04** (onboarding, gateway, approvals) both depend only on PG-02 and can be built in parallel.
- **PG-05** needs prospects from PG-03 and the gateway from PG-04.
- **PG-06** needs real touches from PG-05.
- **PG-07** (imported outcome signals and propensity scores) needs PG-03's entities and scorer. It is fast-follow because the first loop does not need it and its real data waits on an export from Agent Negotiator.

That is six pull requests to the first working loop, plus PG-07 as a fast-follow, against roughly twelve under the source contract's one-demanding-item rule.

## Decisions

- **2026-12-20 — Slice-based delivery groups.** Source: the owner's request for fewer, larger pull requests. The contract's grouping step 2 now groups demanding items by the slice they ship, keeping only hard-to-reverse, depended-on work alone. Alternative: the source rule from `videofactsai/portfolio-paths` (one demanding item per pull request), rejected for speed. Affects every group.
- **2026-12-20 — No legacy exemption.** The imported checker's legacy-initiative inventory and the migration skill were removed, since this repository has no legacy documentation.
- **2026-12-20 — Stack.** Next.js web, Node.js worker, Postgres 17 with PostGIS, npm workspaces, TypeScript, zod, Vitest. Rationale: matches the historical spec's prescribed stack and the owner's existing tooling. Alternatives: n8n as the orchestrator (kept only as optional glue later), a hosted agent platform (revisit when hosting is decided).
- **2026-12-20 — Durable workflows on DBOS, agents on the Claude Agent SDK.** DBOS keeps workflow state in the same Postgres, so no extra queue service; the Agent SDK gives bounded tool-using loops with custom tools. Adopted in PG-02 (DBOS) and PG-03 (Agent SDK); the PG-01 worker only checks the database.
- **2026-12-20 — Schema tool.** Drizzle ORM with SQL migrations generated by drizzle-kit and reviewed as SQL, chosen for typed queries without hiding SQL. Alternative: hand-written SQL with a thin query builder. Settled in WI-03 if the first migration shows a problem.
- **2026-12-20 — Hosting.** Console on Vercel, worker on Railway, Postgres 17 with PostGIS on Neon. Rationale: Vercel functions cap at 800 seconds and DBOS needs a long-lived process with a direct connection and LISTEN/NOTIFY; Railway runs an always-on container with room for headless Chromium; Neon supports PostGIS and preview branches. Alternatives: Fly.io or Render for the worker, Supabase or Railway Postgres for the database. Approved by the owner. Details in the infrastructure research source (currently found at [sources/2026-12-20-infrastructure-research.md](sources/2026-12-20-infrastructure-research.md)).
- **2026-12-20 — Outreach sending.** Separate outreach domains per tenant via the Cloudflare Registrar and DNS APIs (Porkbun as fallback), low-cost mailboxes on them, and Instantly for warmup and sending, with replies pulled into the event log. Forward Email serves main domains only, since its terms require opted-in recipients; transactional providers ban cold outreach. Approved by the owner.
- **2026-12-20 — Data-access package.** The schema, migrations, and tenant-scoped repositories live in `packages/db`, shared by the console and the worker, instead of `apps/worker/src/entities/`. Tenant isolation is enforced in that layer and by `(tenant_id, id)` composite foreign keys; ledgers are made insert-only by database triggers. Postgres row-level security is not enabled yet. Integration tests create and migrate a fresh `marketing_agents_test` database on each run, locally and in CI.
- **2026-12-20 — Operator sign-in.** Better Auth (MIT, Vercel-owned since July 2026) with its Drizzle adapter, users and sessions in our Postgres, public sign-up off, operators created by an admin. Alternatives compared for the owner: Supabase Auth beside Neon (second database; free projects pause when idle), Neon Auth (managed Better Auth; MFA not yet available), Auth.js (maintenance only), Clerk and WorkOS (hosted, user data outside our database), and a hand-built login. Confirmed by the owner on 2026-12-20.
- **2026-12-20 — Default autonomy.** As in the Product Vision table, approved by the owner on 2026-12-20.
- **2026-12-20 — Account maps and activity ship in PG-03 as an added migration.** Source: the owner's choice after the Agent Negotiator design-fit review (currently found at [sources/2026-12-20-agent-negotiator-design-fit.md](sources/2026-12-20-agent-negotiator-design-fit.md)). Adds WI-21 to PG-03 and makes WI-06 depend on it. Alternatives: reopening PG-02 before merge (rejected, it would hold PG-02 up while no data exists), or waiting until Agent Negotiator is scheduled (rejected, discovery would write the thin shape first).
- **2026-12-20 — Propensity scores come from imported outcomes, in a fast-follow group.** WI-22 in a new group PG-07. The tenant's own system keeps its outcome records and exports them; this system imports and scores them, keeping one writer per object. Alternative: computing the score inside Agent Negotiator and importing only the result, still possible through the same import if that product prefers it.
- **2026-12-20 — No graph database.** The contact graph is a few hops deep at well under a million people, so Postgres edge tables suffice. Neo4j would add a second store to host, sync, and re-secure for tenant isolation, consent, and provenance. Apache AGE is not on Neon's supported extension list. Revisit if path queries or graph algorithms become a requirement.
- **2026-12-22 — Deletion keeps a minimal opt-out record.** Source: review of the privacy constraint for tenant contact maps. Deleting a person removes their entity data, while the consent and suppression ledgers keep the normalized contact value and the opt-out so the person is never contacted again. This is the one exception to deletion. Alternative: deleting ledger rows too (rejected, the system could then contact the person again).
- **2026-12-20 — Per-client fields through layered entity types.** Source: the owner's question about each business having its own schema inherited from its industry. Industry layers are reviewed files in the repository, tenant layers are a versioned contract, and values live in a validated JSONB column beside fixed base columns. Adds REQ-028 and WI-23 to PG-03; WI-21 takes its role taxonomy from the entity type. Alternatives: a table or migration per client (rejected, every new client would need a migration and shared code would fork), entity-attribute-value rows (rejected, slow and awkward to query and validate), industry layers stored in the database (possible later if admins need to edit them without a pull request).
