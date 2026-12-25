---
contract_version: 3
profile: full
initiative: marketing-system-foundation
feature_refs:
  - ../../features/product-vision/README.md
  - ../../features/platform/README.md
  - ../../features/onboarding/README.md
  - ../../features/prospect-discovery/README.md
  - ../../features/outreach/README.md
  - ../../features/measurement/README.md
required_reading:
  - kickoff.md
  - design.md#orientation
  - work-breakdown.md
delivery_groups:
  - id: PG-01
    title: LLM-first repository bootstrap
    repository: videofactsai/marketing-agents
    depends_on: []
    rationale: Routine and mechanical. The documentation system was imported verbatim in the first commit (checked by the sha256 manifest in that commit message), so this pull request shows only the adaptation edits, this plan, and a small workspace scaffold. Read the contract's grouping change and the plan's requirements most closely.
  - id: PG-02
    title: Core platform services
    repository: videofactsai/marketing-agents
    depends_on: [PG-01]
    rationale: Demanding slice. Tenancy, shared contracts, the entity store, the consent ledger, the event log, cost metering, and the operator console ship together because none is usable alone. Read tenant isolation, the append-only ledgers, and the contract schemas first.
  - id: PG-08
    title: Entity types, account maps, and cost stops
    repository: videofactsai/marketing-agents
    depends_on: [PG-02]
    rationale: Demanding slice, split from PG-03 on 2026-12-23. The schema discovery writes into, the one path that can erase from the append-only ledgers, and the stops that must hold before any paid call are hard to reverse and everything in PG-03 depends on them, so they are reviewed on their own. Read migration 0006 (the ledger exception and erase_person) first, then cost settlement and the tool stop, the person matching rules, and the layer resolution and upgrade rules.
  - id: PG-03
    title: Prospect discovery end to end
    repository: videofactsai/marketing-agents
    depends_on: [PG-02, PG-08]
    rationale: Demanding slice. Sources, crawler, research loop, scorer, evidence review, and export form one working capability on two unrelated tenants, writing into the entity types and account maps from PG-08. Read the source registry's lawful-use rules, the model-output validation, and the scorer first.
  - id: PG-04
    title: Onboarding, gateway, and approvals
    repository: videofactsai/marketing-agents
    depends_on: [PG-02]
    rationale: Demanding slice. The gateway and approval inbox are the safety boundary for every later send, and onboarding is the first agent to use approvals. Read the gateway's consent, budget, idempotency, and kill-switch paths first. Independent of PG-03, so the two can proceed in parallel.
  - id: PG-05
    title: Outreach and inbound response
    repository: videofactsai/marketing-agents
    depends_on: [PG-03, PG-04]
    rationale: Demanding slice. Creative copy, compliance review, and the Conversation agent only produce value together, sending through the PG-04 gateway to prospects from PG-03. Read the single-owner-per-contact rule and the send path first.
  - id: PG-06
    title: Measurement and weekly report
    repository: videofactsai/marketing-agents
    depends_on: [PG-05]
    rationale: Routine slice that closes the loop. Tracking, conversion capture, score-bucket analysis, and the report depend on real touches from PG-05. Read the query-only rule for report numbers first.
  - id: PG-07
    title: Imported outcome signals and propensity scores
    repository: videofactsai/marketing-agents
    depends_on: [PG-03]
    rationale: Fast-follow slice. The import, its review path, and the propensity scorer only work together, and real data waits on an export from Agent Negotiator, so it stays out of PG-03. Read the shrinkage rule and the unmatched-record path first.
---

# Initiative Entry: Marketing System Foundation

## Goal

Build the first working loop of the multi-agent marketing system described in the **Product Vision** (currently found at [docs/features/product-vision/README.md](../../features/product-vision/README.md)): an operator onboards a client, Discovery finds and evidences prospects or referral partners, the Conversation agent contacts them and answers inbound inquiries through a gated send path, and a weekly report shows which scores turned into meetings. The first tenants are the owner's wedding photography business and the owner's own marketing agency, with a car dealership third and the owner's Agent Negotiator product as a later tenant. The other agents in the roster are recorded as deferred work.

## Source authority

- **Feature entries** in `feature_refs` designate references for each affected area. None describes implemented behavior yet.
- **Feature Kickoff** (currently found at [kickoff.md](kickoff.md)) owns intended requirements and acceptance.
- **Feature Design and Contracts** (currently found at [design.md](design.md)) owns shared design decisions and proposed contracts.
- **Work Breakdown** (currently found at [work-breakdown.md](work-breakdown.md)) is generated from work-item metadata and the `delivery_groups` above, together with `features.json`. Item files own status, tier, evidence, and their one `delivery_group`; this entry owns the list of groups, their order, and the reason for each.

The B2B lead generation specification in Historical sources predates this plan and prescribes a single-business, discovery-only product. Where it conflicts with this initiative (multi-tenant agency product, outreach in scope, slice-based pull requests), the kickoff wins; the spec remains the detailed source for discovery behavior.

## Reading order

Read the designated feature references in `feature_refs`, then the ordered `required_reading` packet:

1. **Feature Kickoff** (currently found at [kickoff.md](kickoff.md)): requirements, scope, and unresolved choices.
2. **Feature Design and Contracts — Orientation** (currently found at [design.md#orientation](design.md#orientation)): shared boundaries and decisions.
3. **Work Breakdown** (currently found at [work-breakdown.md](work-breakdown.md)): which pull request each item belongs to and the merge order; locate the requested item and read its required sections before acting.

An explicitly selected item retains priority. Do not select unrelated work because it is ready or newest.

## Historical sources

- **B2B Lead Generation Agent specification, 2026-12-20** (currently found at [sources/2026-12-20-b2b-lead-generation-spec.md](sources/2026-12-20-b2b-lead-generation-spec.md)) — the owner's original build prompt for a reusable discovery agent, with the wedding referral and Montréal cleaning seed campaigns, research workflow, ranking rubric, and acceptance tests. Use it as the detailed behavior source for WI-06 and WI-07. Its "keep outreach out of this release" boundary and its single-process design are superseded by this initiative.
- **Agent Negotiator design-fit review, 2026-12-20** (currently found at [sources/2026-12-20-agent-negotiator-design-fit.md](sources/2026-12-20-agent-negotiator-design-fit.md)) — checks this plan against the Agent Negotiator tenant's needs and the Neo4j question; the source for REQ-025 to REQ-027, WI-21, and WI-22.
- The agent roster and architecture were agreed in a planning conversation on 2026-12-20 and are now recorded in the Product Vision. That conversation is context, not authorization.
