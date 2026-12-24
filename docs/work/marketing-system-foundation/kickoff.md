# Feature Kickoff: Marketing System Foundation

Back to **Initiative Entry** (currently found at [README.md](README.md)). After the requirements, read **Feature Design and Contracts** (currently found at [design.md](design.md)), then **Work Breakdown** (currently found at [work-breakdown.md](work-breakdown.md)).

## Problem and baseline

The owner wants an agency product that markets client businesses end to end with AI agents. Planning so far produced a detailed discovery-only specification for one business (see Historical sources in the entry) and a system-wide agent roster (see the Product Vision). Nothing is built. This repository was created on 2026-12-20 with the documentation system imported from `videofactsai/portfolio-paths`.

Baseline: no code, no data, no tenants. Every behavior below is intended, not observed.

## Users and roles

- **Agency operator** — agency staff who create tenants, run onboarding, approve audience specs, review discovery results, approve outbound messages, and read reports. The only interactive user in this initiative.
- **Agency admin** — an operator who can also change a tenant's budgets, autonomy levels, and kill switch.
- **Client business (tenant)** — the business being marketed. Clients do not log in during this initiative; they receive reports by email from the operator.
- **Contacts** — external organizations and people discovered or writing in. They never use the system; their data and consent are governed by it.
- **Agents** — Onboarding, Prospect Discovery, Creative Studio, Compliance Reviewer, Conversation, and Analyst. Agents act only through platform services and the Action Gateway.

## Scope

In scope:

- An LLM-first repository: routed documentation, the version 3 contract with slice-based delivery groups, the context-handoff skill, and checks in CI.
- Platform services: tenancy, shared contracts, entity store with provenance, consent and suppression ledger, event log, cost metering, operator console, Action Gateway, approval inbox with autonomy levels.
- Agents: Onboarding, Prospect Discovery, Creative Studio (copy), Compliance Reviewer, Conversation (email), thin Analyst.
- Two tenants from the start, both real: the wedding photography business (referral partners and inbound couples) and the owner's own marketing agency (B2B prospects: businesses that need marketing). A real car dealership follows as the third tenant once the first loop works. The owner's car-negotiation product, Agent Negotiator, is a later tenant: it needs a reusable map of sales, marketing, and decision-maker contacts at US dealerships (REQ-025, REQ-026), a discount-likelihood ranking of dealerships and sales representatives built from its own negotiation results (REQ-027), and US car buyers reached through the consumer routes in the Product Vision.

Out of scope here, recorded as deferred work: paid media, lifecycle and retention, presence and reputation, organic search and content, partnerships management, the Strategy and Research agents, funnel and experimentation, and sourcing named consumer lists beyond inbound capture. Also out of scope: SMS and phone, client self-serve login, billing.

Success for the first loop, measured per tenant over its first four weeks of sending: meetings booked from outreach and inbound replies, positive-reply rate by score bucket, zero compliance incidents, and a spam-complaint rate under 0.1%.

## Requirements

### REQ-001: Data is isolated by tenant

- **Actor and trigger:** any service or agent reading or writing tenant data.
- **Preconditions:** the caller acts for exactly one tenant.
- **Expected behavior:** every tenant-owned record carries `tenant_id`; reads and writes are scoped to the caller's tenant in the data-access layer.
- **Failure behavior:** a request without a tenant, or for another tenant's record, is refused and logged; no data is returned or changed.
- **Acceptance:** automated tests show cross-tenant reads and writes fail for every repository function.

### REQ-002: Shared contracts are versioned, validated data

- **Actor and trigger:** operators and agents creating or editing a BusinessProfile, BrandVoice, AudienceSpec, Offer, or Campaign.
- **Preconditions:** a tenant exists.
- **Expected behavior:** each object has a typed schema, a version, JSON import and export, and validation of every reference at save time. AudienceSpec supports organization, person, household, and partner kinds.
- **Failure behavior:** invalid input is rejected with field-level errors; the stored version is unchanged.
- **Acceptance:** schemas round-trip through export and import unchanged; invalid references are rejected.

### REQ-003: Entities keep provenance and resolve identity

- **Actor and trigger:** Discovery or inbound capture writing organizations, people, contact points, and leads.
- **Expected behavior:** every externally sourced field stores source URL, retrieval time, and snapshot hash; model-derived fields store sources, confidence, and extractor version. Organizations merge deterministically on normalized domain or registry ID; uncertain matches go to a review queue. A ContactPoint records how it was obtained and its permitted use.
- **Failure behavior:** a write without provenance is rejected. A merge never discards a source.
- **Acceptance:** duplicate organizations from two sources produce one record with both sources; an ambiguous match lands in review.

### REQ-004: Consent and suppression gate every contact

- **Actor and trigger:** the gateway before any send; Discovery before spending enrichment credits.
- **Expected behavior:** an append-only ledger records consent basis, purpose, channel, jurisdiction, evidence, expiry, and revocation per contact point. A deterministic `canContact(contactPoint, channel, purpose, at)` decides. Opt-outs, bounces, complaints, and existing customers are suppressed.
- **Failure behavior:** missing or expired consent means no contact; there is no override path for agents. An agent can record that someone opted out but not that they opted in; a grant comes from an operator or from the service that received it.
- **Erasure:** the ledger has one exception to append-only. When a person asks to be deleted (REQ-026), one database function blanks the free-text evidence on their consent and suppression records and adds an opt-out, keeping every decision, basis, purpose, channel, jurisdiction, and date. Nothing else can change or remove a ledger row.
- **Acceptance:** tests cover each basis, revocation, expiry, and suppression, and show the ledger has no update or delete path other than that erasure.

### REQ-005: Every action and outcome is an event

- **Actor and trigger:** services and agents performing work.
- **Expected behavior:** an append-only event log records actions, touches, gateway decisions, conversions, and spend with tenant, actor, campaign, and timestamps.
- **Failure behavior:** a failed event write fails the action it records.
- **Acceptance:** each gateway decision and each discovery run produces the expected events.

### REQ-006: Operators manage tenants in a console

- **Actor and trigger:** an authenticated operator.
- **Expected behavior:** create a tenant, edit and approve its contracts, start and watch discovery and onboarding runs, review queues, and see costs. Only authenticated operators can reach the console.
- **Failure behavior:** unauthenticated requests are refused; validation errors are shown next to fields.
- **Acceptance:** an operator completes create-tenant through approve-audience-spec without database access.

### REQ-007: Onboarding drafts a Business Profile for review

- **Actor and trigger:** an operator starts onboarding with intake answers and a website URL.
- **Expected behavior:** the Onboarding agent crawls the site within limits and drafts a BusinessProfile, BrandVoice, conversion definitions, and one or more AudienceSpecs, each field citing its source. The operator edits and approves.
- **Failure behavior:** unreachable sites or thin evidence leave fields unknown rather than invented.
- **Acceptance:** for the two first tenants, drafts need only operator edits, and every non-empty field cites a source.

### REQ-008: Discovery finds, researches, and scores prospects for any tenant

- **Actor and trigger:** an operator runs discovery for an approved AudienceSpec.
- **Expected behavior:** source adapters with declared lawful use and terms find candidates; identity resolves before paid enrichment; a bounded research loop fills fields with cited evidence; a versioned, deterministic scorer ranks them with feature breakdowns and a separate research-confidence score. Works for wedding referral partners and tech-startup prospects with configuration only.
- **Failure behavior:** budget caps stop the run cleanly with partial results; unsupported claims stay unknown; failed sources are reported, not hidden.
- **Acceptance:** each tenant gets a ranked list whose every claim links evidence, within its budget, with no tenant-specific code.

### REQ-009: Operators review evidence and export approved prospects

- **Actor and trigger:** an operator reviewing a discovery run.
- **Expected behavior:** per prospect, the console answers why it fits, what evidence supports it and when it was observed, what relationship to propose, which route to use and how it was obtained, and the next action. Operators approve, reject, or annotate; approved prospects export as CSV and JSON.
- **Failure behavior:** export excludes unapproved and suppressed prospects.
- **Acceptance:** an operator can review a prospect's five answers in under two minutes from the evidence shown.

### REQ-010: The Action Gateway is the only path to external effects

- **Actor and trigger:** any agent requesting a send, publish, spend, or site change.
- **Expected behavior:** the gateway checks consent, budget, policy, approval state, rate limits, send windows, and idempotency, then executes through the channel adapter or refuses with a reason. It supports dry-run and a per-tenant and global kill switch. Agents hold no channel credentials.
- **Failure behavior:** any failed check refuses the action and records why; retries never duplicate an executed action.
- **Acceptance:** tests show each check refusing, idempotent retry, dry-run, and kill switch.

### REQ-011: Approvals and autonomy levels govern actions

- **Actor and trigger:** an action request whose autonomy level needs a person.
- **Expected behavior:** the approval inbox shows the action, its rationale, evidence, and a diff; operators approve, edit-and-approve, reject, or batch-approve. Autonomy is set per tenant and action type, defaults as in the Product Vision, and drops back automatically on a complaint, bounce spike, compliance flag, or override.
- **Failure behavior:** an action never runs before its required approval.
- **Acceptance:** default levels match the Product Vision table, and an automatic downgrade takes effect on the next request.

### REQ-012: The Conversation agent runs one-to-one email

- **Actor and trigger:** an approved campaign targeting prospects, or an inbound inquiry.
- **Expected behavior:** writes first-touch and follow-up emails to partners or prospects and fast replies to inbound inquiries, qualifies, proposes a meeting, and hands off to the operator with a context packet. It is the only agent that messages a contact with no recorded conversion and no nurture opt-in, and it sends only through the gateway from a verified outreach domain. Every tenant gets its own outreach domains, separate from its main domain: the platform registers them, sets SPF, DKIM, and DMARC, warms each mailbox before first send, and caps daily sends per mailbox, so one tenant's reputation never affects another's or its main domain.
- **Failure behavior:** a second sequence to the same contact is refused; replies stop a sequence.
- **Acceptance:** for each first tenant, messages send through approval, replies are threaded, and handoffs reach the operator.

### REQ-013: Outbound copy is grounded and reviewed

- **Actor and trigger:** Creative Studio drafting copy; the Compliance Reviewer before any send.
- **Expected behavior:** copy uses only cited findings, approved claims, and Brand Voice; each draft records its lineage. The reviewer returns pass, fix, or escalate, checking claims against evidence, banned claims, jurisdiction rules, PII, and tone. A first touch to a prospect links the tenant's privacy notice; the reviewer returns fix when that link is missing, and later messages in the same conversation do not need it.
- **Failure behavior:** a draft without a passing verdict cannot be sent.
- **Acceptance:** a seeded set of drafts with invented facts and banned claims is caught by the reviewer.

### REQ-014: Results are measured and reported weekly

- **Actor and trigger:** weekly per tenant, or on demand by an operator.
- **Expected behavior:** campaign links carry UTMs; inbound forms create contacts with consent records; the Analyst reports sends, deliveries, replies, positive replies, meetings, cost per meeting, and conversion by score bucket, with every number produced by a query.
- **Failure behavior:** missing data is shown as missing, never estimated.
- **Acceptance:** report numbers match direct queries on the same data.

### REQ-015: Costs are metered and capped

- **Actor and trigger:** any model call, data-vendor call, or send.
- **Expected behavior:** costs are recorded per tenant, agent, run, and tool; caps stop work cleanly; circuit breakers trip on repeated failures, counted per run across every workflow that shares it. Every tenant has a monthly cap ($100 unless an admin sets another) and no run may be capped above $100. Each billable tool states the most one call can cost, reserves that much before the call, and holds its provider to it.
- **Failure behavior:** exceeding a cap halts new work for that scope and alerts the operator. A call that costs more than its tool's stated maximum is recorded in full, halts its run, and stops that tool for every tenant until an admin lets it run again, because the caps are only as good as that maximum.
- **Acceptance:** a run that would exceed its cap stops at the cap with partial results saved.

### REQ-016: The repository is LLM-first

- **Actor and trigger:** any agent or person starting work in the repository.
- **Expected behavior:** AGENTS.md and CLAUDE.md route through the Documentation Guide; the version 3 contract with slice-based delivery groups, templates, and the context-handoff skill are present; `docs:check`, lint, typecheck, and tests run in CI.
- **Failure behavior:** CI fails on contract violations.
- **Acceptance:** `npm run docs:check` passes on this plan, and CI runs all four checks on pull requests.

### REQ-017: Paid media (deferred)

Paid Media agent with platform audiences from consumer and organization specs, budget caps, and approval on launch. Deferred to a later initiative; mapped to WI-13.

### REQ-018: Lifecycle and retention (deferred)

Lifecycle agent for post-conversion flows, nurture, referral and review asks. Deferred; mapped to WI-14.

### REQ-019: Presence, listings, and reputation (deferred)

Listings, review requests and replies, mention monitoring. Deferred; mapped to WI-15.

### REQ-020: Organic search and content (deferred)

Keyword strategy, briefs, audits, publishing. Deferred; mapped to WI-16.

### REQ-021: Partnerships management (deferred)

Partner onboarding, referral links, attribution, payouts. Deferred; mapped to WI-17.

### REQ-022: Strategy and Research agents (deferred)

Automated positioning, offers, channel mix, and cited market research. Deferred until outcome data exists; mapped to WI-18.

### REQ-023: Funnel and experimentation (deferred)

Landing pages, forms, and experiment framework. Deferred; mapped to WI-19.

### REQ-024: Named consumer lists from lawful sources (deferred)

Consumer AudienceSpecs producing named contacts from consented marketplaces, public requests answered on-platform, and postal data, beyond inbound capture. Deferred; mapped to WI-20.

### REQ-025: Account maps show who holds which role at an organization

- **Actor and trigger:** an operator, or an agent through a service, asks for the people at one organization or a set of related organizations, such as a dealer group and its rooftops.
- **Preconditions:** discovery has written people, their roles, and their contact points for the tenant.
- **Expected behavior:** a person can hold roles at several organizations over time. Each role keeps the title as found plus a normalized function, seniority, and decision role (decision maker, influencer, user, or unknown), with provenance. The organization's entity type (REQ-028) defines the role taxonomy and maps it to those generic fields, and the AudienceSpec selects the roles it targets, so shared code stays free of industry terms. Organizations link to each other with typed relationships, such as parent and franchise, and carry an address, a PostGIS point, and an open or closed status. The account map groups an organization's people by function and decision role and shows each contact point with its status.
- **Failure behavior:** a role without a source is rejected. A title that does not map to the tenant's taxonomy keeps its raw title and an unknown function rather than a guess. Ambiguous person matches go to the review queue.
- **Acceptance:** for a fixture dealer group with two rooftops, the account map lists every decision maker per rooftop and at group level, from one query and with no dealership-specific code.

### REQ-026: Contacts, roles, and organizations show whether they are still active

- **Actor and trigger:** discovery or a re-verification run records a new observation, or a send bounces.
- **Expected behavior:** a role is active while a source has confirmed it within the tenant's freshness window, unknown once that window passes, and departed when a newer snapshot of the same source no longer lists the person at that organization or a source states that this specific role ended. A source naming another employer adds a role and does not end this one, since a person can hold roles at several organizations. A contact point carries a deliverability status (unverified, valid, risky, invalid, or bounced) with when and how it was checked, separate from consent and suppression. An organization is open, closed, or unknown, from sources such as a licensing registry. Status changes are events. Status is computed by code, not by a model. A scheduled worker sweep stores the move to unknown when a window passes with no new observation, so expiry also writes its event.
- **Failure behavior:** a status never becomes active without a source observation inside the window. A departed role keeps its history.
- **Deletion:** a deletion request for a person removes the person, their roles, leads, field provenance, queued identity reviews, and derived scores. Each of their contact points is reduced to its channel and normalized value, permits no use, and carries an opt-out, so an address of the person's own (an email that is not a team mailbox, or a social profile) is recognized and refused if a source shows it again. A phone number, postal address, or team mailbox they held stays opted out, but a colleague listed with it is still stored. Their consent and suppression records keep the decision and its dates with the evidence blanked, and events about them keep their type and time with the payload blanked. Nothing personal is added afterwards: a consent grant on an erased address is refused, and a later revocation or suppression is recorded without its evidence. This is the recorded retention exception to deletion and the one exception to the append-only ledgers (REQ-004); one database function performs it, only an operator can ask for it, and no address is kept as a hash, since a hash of an address is still personal data. One thing is kept so that the deletion lasts, by the owner's decision of 2026-12-23: keyed hashes of the person's name, per organization they had a role at, with the key held outside the database. A later candidate with that name at that organization is not stored; an operator decides whether it is the same person, and if it is, no copy of the candidate is kept. These hashes are part of the recorded retention exception.
- **Acceptance:** with recorded fixtures, a person removed from a staff page becomes departed, a role past the window becomes unknown, and a bounced address stops counting as reachable.

### REQ-027: Imported outcome signals produce a versioned propensity score

- **Actor and trigger:** a tenant with its own outcome data, such as Agent Negotiator's negotiation results, imports it; an operator or agent ranks organizations or people by the tenant's propensity rubric, such as likelihood of a large discount.
- **Preconditions:** the import names its source system and the external IDs that link each record to an organization or person.
- **Expected behavior:** imports are validated, tenant-scoped, and kept with their source and import time. A deterministic, versioned scorer computes the tenant's propensity rubric from imported outcomes and from market signals that work before any outcome exists, shrinking small samples toward the organization's and its parent's averages. Each score stores its value, confidence, feature breakdown, and scorer version, beside any fit score on the same entity.
- **Failure behavior:** records whose external IDs match nothing go to review and are not scored. An entity with too little data shows a low-confidence score rather than a confident one.
- **Acceptance:** for a fixture import, the ranking is reproducible, a representative with one outcome does not outrank one with many similar outcomes, and every score shows the evidence behind it.

### REQ-028: Entity types inherit fields from industry layers and tenant layers

- **Actor and trigger:** an admin defines or changes an industry layer; an operator sets a tenant's layer; discovery or an operator writes an organization, person, or lead of a given type.
- **Preconditions:** the base fields every entity has (identity, location, provenance, consent links) exist and stay fixed.
- **Expected behavior:** an entity type, such as `weddings.venue` or `automotive.franchised_dealer`, is built from layers. Industry layers are versioned definitions that can inherit from an exact version of a parent industry layer and add fields, a role taxonomy, and default fit criteria. A tenant layer pins one industry layer version and can add fields, hide inherited ones, mark them required, and add or remove allowed values. The resolved type validates every write; extra values are stored with the same per-field provenance as base fields. A tenant has at most one tenant layer per entity type, found by tenant and entity type key, and each type carries its own pin; the latest approved version of that layer is the active one. Changing an industry layer never changes a tenant until an operator upgrades its pin by approving a version that names the new one.
- **Failure behavior:** a layer that changes a field's type, overrides a base field, or creates an inheritance cycle is rejected at save. A write with an unknown or invalid field is rejected with a field error. A record keeps its type, except that an operator's decision may move it to a type that inherits from its own, when the record fits that type. An upgrade that would make stored records invalid lists them for review before it applies. An upgrade that removes a role an AudienceSpec targets is blocked until that AudienceSpec is edited.
- **Acceptance:** a wedding photographer tenant targeting venues sees inherited venue fields plus its own, the Agent Negotiator tenant sees dealership fields, and neither needs code or a migration of its own.

## Constraints and risks

- **Legal and platform rules:** commercial email rules (CAN-SPAM, California Business and Professions Code 17529.4 on harvested addresses, CASL, GDPR where recipients are covered) and mailbox-provider sender requirements. These were drafted from model knowledge and must be verified before WI-09 and WI-11 rely on them.
- **Deliverability:** outreach sends from separate verified domains with volume ramps; the client's main domain is never used for cold outreach.
- **Privacy:** contact data stays tenant-scoped; no consumer data is bought; personal data stays out of logs and evidence. Business contact data about California residents has been covered by California's privacy law since the B2B exemption ended on 2023-01-01, so tenant contact maps must support notice and deletion; verify before outreach relies on it. Rankings of individual people use only observed behavior, with evidence shown.
- **Cost:** model and data-vendor spend is capped per tenant and run. Data-vendor spend starts at a hard cap of $100 a month across all tenants.
- **Security:** secrets server-side only; fetched content and inbound email are data, never instructions; agents have narrow tools.
- **Accessibility:** the operator console meets keyboard and contrast basics; mobile layout is not required for an internal console.
- **Rollout:** local-first until each slice deploys to the decided hosts: Vercel for the console, Railway for the worker, and Neon for Postgres.

## Open decisions

None. Decided on 2026-12-20 (see the design's Decisions):

- **Hosts:** console on Vercel, worker on Railway, Postgres 17 with PostGIS on Neon. DBOS uses Neon's direct connection; Vercel uses the pooled one.
- **Outreach sending stack:** every tenant gets separate outreach domains registered and configured through the Cloudflare Registrar and DNS APIs, low-cost SMTP or Google mailboxes on them, and Instantly for warmup and sending. Forward Email stays on main domains only, because its terms require opted-in recipients. The first pass sends for focusonyouphotography.com.

## Changes to requirements

- 2026-12-20: initial version, written from the agreed agent roster, the owner's answers (agency product starting with the wedding business; service businesses and tech startups; both ad audiences and named consumer lists; recommended autonomy defaults), and the request for a new LLM-first repository with fewer, larger pull requests. 
- 2026-12-20: second tenant is the owner's own marketing agency, with a car dealership third; console hosting is Vercel; first-pass sending is for focusonyouphotography.com.
- 2026-12-20: data-vendor cap set at $100 a month; REQ-012 now requires separate, warmed outreach domains for every tenant.
- 2026-12-20: hosts and outreach sending stack approved by the owner.
- 2026-12-20: added REQ-025 to REQ-027 for the Agent Negotiator tenant (account maps, active status, and imported propensity scores), from the owner's request and the design-fit review in the design's Decisions. The schema changes ship as a new migration in PG-03; REQ-027 ships in PG-07.
- 2026-12-20: added REQ-028 (entity types built from industry and tenant layers), from the owner's question about per-business schemas inheriting from an industry; ships in PG-03 with WI-23. REQ-025's role taxonomy now comes from the entity type.
- 2026-12-23: changes from the reviews of pull request 4 (CodeRabbit and the adversarial review at https://claude.ai/artifact/9sKCh1bpVgH6GVX85Cacf8). REQ-026: any erased address refuses a later write, nothing personal can be added to an erased address, person matching is settled by organization and title with each question asked once, and a late sweep decides with the time it runs at. REQ-028: a record may move to a type that inherits from its own by an operator's decision. REQ-004 and REQ-015: resolving a queued match, releasing the kill switch, and creating a tenant need an operator. New scenarios WI-21-T08, WI-23-T07, and WI-24-T05. Open for the owner: whether an erased person is remembered by a do-not-collect record, so that a new address under the same name is not collected again.
- 2026-12-23: second pass of the pull request 4 adversarial review. REQ-026: only an erased address of the person's own refuses a later write, which replaces "any erased address" in the entry above, because a main line shared by colleagues had them marked departed; and a queued question about a candidate is checked before an automatic merge. Scenarios WI-21-T04 and WI-21-T06 cover both.
- 2026-12-23: the owner decided the question left open above. REQ-026: an erased person is remembered by keyed hashes of their name per organization, a matching candidate goes to an operator and is not stored, and a rejected one leaves no copy. This narrows "nothing is kept as a hash" to addresses. New setting `ERASURE_MARKER_KEY` for the worker and the console; migration 0010. Scenario WI-21-T06 covers it.
- 2026-12-23: third pass of the pull request 4 adversarial review (finding N6). REQ-025: two names that differ only by a generational suffix (Jr, Sr, II, III, IV) are never treated as one name and go to review, and two entries of one name in one snapshot go to review also when both list the same shared address. Scenario WI-21-T04 covers both.
- 2026-12-23: CodeRabbit's second review of pull request 4. REQ-026: a deletion also removes queued candidates who share the person's name or list one of their addresses (migrations 0008 and 0009), an open question gains the people stored after it was asked, and a title its holder left does not settle which of two same-named people an entry is. REQ-028: a sighting under a more general type applies only what the stored type can hold, and a queued candidate of a type the tenant has not approved cannot be merged. REQ-015: a repeated failure record returns the count of its first recording. Also fixed: an edit or merge of an organization that named no attribute lost its new name, address, or identity keys.
- 2026-12-23: settled four gaps the PR 3 review left open, and the PR 2 review findings that matter before paid calls. Source: the review comments on pull request 3, the PR 2 adversarial review, and the owner's go-ahead to build them with the schema changes. REQ-004 and REQ-026 now agree on person erasure (one database function, evidence and payloads blanked, contact points reduced to channel and normalized value, nothing hashed). REQ-028 states the tenant layer's identity: one per tenant and entity type key, each with its own pin, active at its latest approved version. REQ-015 adds the per-call maximum, the platform-wide tool stop, the mandatory tenant cap, the run cap maximum, and the per-run circuit breaker (WI-24). Affects WI-03, WI-04, WI-05, WI-21, WI-23; new scenarios WI-10-T03 (REQ-013 now requires the privacy-notice link in first-touch copy) and WI-22-T05.
