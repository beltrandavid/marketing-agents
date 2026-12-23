# Feature Entry: Platform Services

Start through the **Documentation Guide** (currently found at [docs/README.md](../../README.md#task-router)). Back to **Features Documentation Index** (currently found at [docs/features/README.md](../README.md)).

## Identity and scope

- **Feature ID:** platform
- **Aliases:** platform services, entity store, consent ledger, event log, action gateway, approvals, tenancy
- **Scope:** Deterministic services every agent builds on: tenants and shared contracts, the entity store with provenance, the consent and suppression ledger, the event log, the Action Gateway, the approval inbox with autonomy levels, and cost governance. No model calls inside these services.

## Current references and reading order

| Responsibility | Designated source | Authority and verification limits |
| --- | --- | --- |
| Behavior and permissions | No verified current reference established. Intended behavior is in the **Marketing System Foundation kickoff** (currently found at [kickoff.md](../../work/marketing-system-foundation/kickoff.md#requirements)). | Partly implemented as of 2026-12-23; the work items own what is verified. The Action Gateway and approval inbox are not built. |
| Architecture and integration contracts | **Product Vision** (currently found at [product-vision/README.md](../product-vision/README.md)) and the **Marketing System Foundation design** (currently found at [design.md](../../work/marketing-system-foundation/design.md)). | The design leads; code exists for tenancy, contracts, entities, consent, events, costs, entity types, and account maps. |
| Platform differences | Not applicable: one web operator console and one worker, no client platforms. | None. |
| Reusable testing | No reusable scenarios yet. Scenarios are defined in the initiative's work items. | Move durable scenarios here when the work is delivered. |

## Initiatives

- **Marketing System Foundation** (currently found at [docs/work/marketing-system-foundation/README.md](../../work/marketing-system-foundation/README.md)) — full profile, contract version 3. Builds the first working loop across all five feature areas.

## Gaps and discrepancies

Implemented so far, in `packages/core`, `packages/db`, `apps/worker`, and `apps/web`: tenants and versioned contracts with operator approval; the entity store with field provenance; the consent and suppression ledgers and the event log; cost reservations with run, tenant, and platform caps, tool stops, and a per-run circuit breaker; layered entity types; roles, organization relationships, and account maps; and erasing a person on request. The Action Gateway, the approval inbox, and autonomy levels are not built. Each work item's Remaining limitations lists what its part leaves open. This entry still has no verified current reference: move durable behavior and scenarios here once the first slice is deployed.

## Maintenance

Update these links and source responsibilities when authority changes. Keep reusable behavior, contracts, and testing here and delivery progress in the owning initiative.
