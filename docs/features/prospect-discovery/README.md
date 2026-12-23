# Feature Entry: Prospect Discovery

Start through the **Documentation Guide** (currently found at [docs/README.md](../../README.md#task-router)). Back to **Features Documentation Index** (currently found at [docs/features/README.md](../README.md)).

## Identity and scope

- **Feature ID:** prospect-discovery
- **Aliases:** discovery, lead generation, lead gen, b2b lead generation, enrichment, scoring
- **Scope:** Given an approved audience spec, finding matching organizations and people from lawful sources, resolving identity, researching each with cited evidence, scoring with a versioned scorer, and letting an operator review and export the results. Never contacts anyone.

## Current references and reading order

| Responsibility | Designated source | Authority and verification limits |
| --- | --- | --- |
| Behavior and permissions | No verified current reference established. Intended behavior is in the **Marketing System Foundation kickoff** (currently found at [kickoff.md](../../work/marketing-system-foundation/kickoff.md#requirements)). | Proposed as of 2026-12-23. Only the data model discovery writes to is implemented. |
| Architecture and integration contracts | **Product Vision** (currently found at [product-vision/README.md](../product-vision/README.md)) and the **Marketing System Foundation design** (currently found at [design.md](../../work/marketing-system-foundation/design.md)). | The design leads; no discovery pipeline code yet. |
| Platform differences | Not applicable: one web operator console and one worker, no client platforms. | None. |
| Reusable testing | No reusable scenarios yet. Scenarios are defined in the initiative's work items. | Move durable scenarios here when the work is delivered. |

## Initiatives

- **Marketing System Foundation** (currently found at [docs/work/marketing-system-foundation/README.md](../../work/marketing-system-foundation/README.md)) — full profile, contract version 3. Builds the first working loop across all five feature areas.

## Gaps and discrepancies

The discovery pipeline itself (search, crawl, extraction, merging, ranking, review, and export) is not implemented. What exists is the data model it will write to, owned by the platform feature: typed organizations and people with validated attributes, roles with observed status, organization relationships, contact-point deliverability, person matching with a review queue, and a score table. The first industry layers for weddings, business services, and automotive retail are in `packages/core/entity-types/`. Update this entry when the discovery work items are delivered.

## Maintenance

Update these links and source responsibilities when authority changes. Keep reusable behavior, contracts, and testing here and delivery progress in the owning initiative.
