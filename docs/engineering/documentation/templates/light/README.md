---
contract_version: 1
profile: light
initiative: replace-initiative-slug
feature_refs:
  - ../../features/replace-feature/README.md
required_reading:
  - ../../features/replace-feature/README.md
id: WI-01
title: Replace with the bounded outcome
status: planned
owner: unassigned
requirements:
  - REQ-001
depends_on: []
tests:
  - id: WI-01-T01
    requirements:
      - REQ-001
    kind: manual
evidence: []
---

# Lightweight Work Record: Replace initiative title

## Goal

Replace with the bounded fix/maintenance/adoption outcome, scope, and exclusions. Use a full initiative if there are multiple independently owned items or shared design decisions.

## Source authority

This record owns the requirement, status, scenarios, and evidence for this work. **Feature Entry** (currently found at [replace-feature/README.md](../../features/replace-feature/README.md)) designates current references and verification limits. Replace with observed baseline/code/test evidence and any unresolved contradiction. Intended behavior and deployment claims require separate support.

## Reading order

Read **Feature Entry** (currently found at [replace-feature/README.md](../../features/replace-feature/README.md)) and its designated current references. Replace or extend `required_reading` with the exact named feature/contract sections needed for this task. Keep this list consistent with the metadata; do not add self or parent entry links to required reading.

## Historical sources

Replace with named sources, preserved IDs/evidence, and verification limits, or state that no historical work was imported.

## Requirements

### REQ-001: Replace with the observable outcome

Replace with actor/trigger, preconditions, expected behavior, boundaries/failures, and measurable acceptance. Record subsequent requirement changes here with date, rationale, decision source, and affected scenarios.

## Current state

- **Blockers:** Replace with unresolved blockers or “None” with its basis.
- **Next action:** Replace with the concrete next action.

## Who

Replace with affected users and permission roles; identify implementation, review, and integration responsibilities. Front matter owns the implementation owner.

## What

Reference REQ-001. Replace with item-specific acceptance and exclusions without repeating the shared requirement.

## When

Replace with triggers, preconditions, sequence, external prerequisites, and completion conditions.

## Where

Replace with affected components, routes, backend functions, data, platforms, and existing code links. Distinguish planned files from existing paths.

## How

Replace with relevant contract links, integration boundaries, state transitions, failure handling, and decisions/rationale. Promote to full if this requires a shared design phase.

## Testing

### WI-01-T01: Replace with a concrete scenario

- **Preconditions/input:** Replace with concrete values and initial state.
- **Action:** Replace with the action or command.
- **Expected result:** Replace with observable outcomes and preserved invariants.
- **Implementation/location:** Replace with test level and existing file link or planned location.

Add scenarios for happy paths, edge cases, failures, and regressions. Address relevant authorization, accessibility, responsive, concurrency, performance, migration, and rollback concerns. Explain exclusions rather than leaving boilerplate unchecked.

This template declares `contract_version: 1`. To adopt the version 3 test rules, set `contract_version: 3` and give each automated test a `selector` or a `command` in front matter, as the contract's "Finding each automated test" section describes. A lightweight record never takes a tier or delivery groups.

## Delivery

- **Implementation:** Not started; add implementation/PR references when available.
- **Acceptance verification:** Not run; front-matter `evidence` records actual results.
- **Deployment/release:** Replace with planned rollout or a reason it does not apply.
- **Documentation:** Replace with durable references/testing updates this record owns.
- **Remaining limitations:** Replace with known gaps and follow-up.

No breakdown is generated for light records. For blocked/deferred add `reason`; for confirmed-done add `confirmation` with date and source. Before completion add real evidence with scenarios, revision, date, environment, result, source, and limitations. Remove all scaffold instructions and placeholders after filling the record.
