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

The shared objects and their owners are defined in the Product Vision's Shared contracts table. This initiative implements BusinessProfile, BrandVoice, AudienceSpec, Offer, Campaign, Organization, Person, ContactPoint, Lead, Consent, Event, ActionRequest, Asset, and ResearchFinding. Experiment, Order, and Customer wait for deferred work.

Invariants every implementation keeps:

- Every record has `tenant_id`, `created_by` (agent and version, or operator), `created_at`, and `version`.
- External facts store source URL, retrieval time, and snapshot hash; model-derived fields store sources, confidence, and extractor version.
- Consent and Event are insert-only.
- An ActionRequest has an idempotency key unique per tenant; executing it twice is impossible.
- Events are named `<object>.<past-tense verb>`, for example `prospect.qualified`, `action.refused`, `touch.replied`.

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

That is six pull requests to the first working loop, against roughly twelve under the source contract's one-demanding-item rule.

## Decisions

- **2026-12-20 — Slice-based delivery groups.** Source: the owner's request for fewer, larger pull requests. The contract's grouping step 2 now groups demanding items by the slice they ship, keeping only hard-to-reverse, depended-on work alone. Alternative: the source rule from `videofactsai/portfolio-paths` (one demanding item per pull request), rejected for speed. Affects every group.
- **2026-12-20 — No legacy exemption.** The imported checker's legacy-initiative inventory and the migration skill were removed, since this repository has no legacy documentation.
- **2026-12-20 — Stack.** Next.js web, Node.js worker, Postgres 17 with PostGIS, npm workspaces, TypeScript, zod, Vitest. Rationale: matches the historical spec's prescribed stack and the owner's existing tooling. Alternatives: n8n as the orchestrator (kept only as optional glue later), a hosted agent platform (revisit when hosting is decided).
- **2026-12-20 — Durable workflows on DBOS, agents on the Claude Agent SDK.** DBOS keeps workflow state in the same Postgres, so no extra queue service; the Agent SDK gives bounded tool-using loops with custom tools. Adopted in PG-02 (DBOS) and PG-03 (Agent SDK); the PG-01 worker only checks the database.
- **2026-12-20 — Schema tool.** Drizzle ORM with SQL migrations generated by drizzle-kit and reviewed as SQL, chosen for typed queries without hiding SQL. Alternative: hand-written SQL with a thin query builder. Settled in WI-03 if the first migration shows a problem.
- **2026-12-20 — Hosting.** Console on Vercel, worker on Railway, Postgres 17 with PostGIS on Neon. Rationale: Vercel functions cap at 800 seconds and DBOS needs a long-lived process with a direct connection and LISTEN/NOTIFY; Railway runs an always-on container with room for headless Chromium; Neon supports PostGIS and preview branches. Alternatives: Fly.io or Render for the worker, Supabase or Railway Postgres for the database. Approved by the owner. Details in the infrastructure research source (currently found at [sources/2026-12-20-infrastructure-research.md](sources/2026-12-20-infrastructure-research.md)).
- **2026-12-20 — Outreach sending.** Separate outreach domains per tenant via the Cloudflare Registrar and DNS APIs (Porkbun as fallback), low-cost mailboxes on them, and Instantly for warmup and sending, with replies pulled into the event log. Forward Email serves main domains only, since its terms require opted-in recipients; transactional providers ban cold outreach. Approved by the owner.
- **2026-12-20 — Data-access package.** The schema, migrations, and tenant-scoped repositories live in `packages/db`, shared by the console and the worker, instead of `apps/worker/src/entities/`. Tenant isolation is enforced in that layer and by `(tenant_id, id)` composite foreign keys; ledgers are made insert-only by database triggers. Postgres row-level security is not enabled yet. Integration tests create and migrate a fresh `marketing_agents_test` database on each run, locally and in CI.
- **2026-12-20 — Operator sign-in.** Better Auth (MIT, Vercel-owned since July 2026) with its Drizzle adapter, users and sessions in our Postgres, public sign-up off, operators created by an admin. Alternatives compared for the owner: Supabase Auth beside Neon (second database; free projects pause when idle), Neon Auth (managed Better Auth; MFA not yet available), Auth.js (maintenance only), Clerk and WorkOS (hosted, user data outside our database), and a hand-built login. Recommended by Claude; awaiting the owner's confirmation.
- **2026-12-20 — Default autonomy.** As in the Product Vision table, approved by the owner on 2026-12-20.
