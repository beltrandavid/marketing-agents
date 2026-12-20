---
id: WI-01
title: Replace with the item outcome
status: planned
tier: mvp
owner: unassigned
delivery_group: PG-01
requirements:
  - REQ-001
depends_on: []
required_reading:
  - ../kickoff.md#req-001-replace-with-an-observable-behavior
  - ../design.md#contracts-and-integration
tests:
  - id: WI-01-T01
    requirements:
      - REQ-001
    kind: unit
    selector:
      runner: vitest
      name: WI-01-T01
evidence: []
---

# WI-01: Replace with the item outcome

## Current state

- **Blockers:** Replace with unresolved blockers or “None” with its basis.
- **Next action:** Replace with the concrete next action.
- **Required reading:** Read the ordered metadata links before implementing; update anchors when the referenced headings change.

## Who

Replace with affected users and permission roles. Identify implementation, agent, reviewer, and integration responsibilities where applicable; `owner` in front matter is the canonical implementation owner.

## What

Reference REQ-001 and describe this item's specific behavior, acceptance, boundaries, and exclusions. Do not copy the shared requirement text.

## When

Replace with triggers, preconditions, interaction sequence, dependency readiness, execution sequence, and completion conditions. Front matter owns item dependencies, the item's `tier` (`mvp`, `fast-follow`, or `future`), and the `delivery_group` this item ships in; name external prerequisites here. Being next in a group or unblocked does not start the item.

## Where

Replace with affected components, routes, backend functions, data, and platforms. Link existing code and distinguish planned files from existing paths.

## How

Replace with named integration contracts, boundaries, state transitions, failure handling, and implementation decisions specific to this item. Shared decisions remain in the design.

## Testing

### WI-01-T01: Replace with a concrete scenario

- **Preconditions/input:** Replace with concrete values and initial state.
- **Action:** Replace with the action or command.
- **Expected result:** Replace with observable outcomes, including preserved invariants.
- **Implementation/location:** Replace with the chosen test level and existing file link or planned location. Add `path` metadata only once that file exists. In front matter, give each automated test a `selector` (a runner and the literal test name it lists) or, only when no supported runner can list the test, a `command` that runs it and contains its `path`; manual and static tests take neither. The latest evidence for an automated test names its `revision` as a full 40-character commit.

Add scenario IDs for happy paths, edge cases, failures, and regression risks. Address authorization, accessibility, 375px responsive behavior/44px targets, concurrency, performance, migration, and rollback as applicable. Explain concerns that are not applicable; generic “test thoroughly” is insufficient.

## Delivery

- **Implementation:** Not started; replace with implementation references. `PG-01` is a planning identifier, not a pull request number.
- **Pull request:** Replace with the full URL of the pull request that delivers this item's group, once it exists. Tools read only this labelled line; any other URL here is a mention.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Replace with planned rollout or a reason it does not apply. Do not infer deployment from completion.
- **Documentation:** Replace with affected durable feature/testing references and updates this item owns.
- **Remaining limitations:** Replace with known gaps and required follow-up.

For blocked/deferred status add a nonempty `reason` to front matter. For confirmed-done add `confirmation: { date: YYYY-MM-DD, source: "Who or what confirmed acceptance, with a source" }`. Add real evidence with scenarios, revision, date, environment, result, source, and limitations before claiming completion; do not copy example results as actual runs.
