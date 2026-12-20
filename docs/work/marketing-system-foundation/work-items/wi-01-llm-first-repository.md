---
id: WI-01
title: Repository routes agents through the documentation contract
status: done-awaiting-confirmation
tier: mvp
owner: claude
delivery_group: PG-01
requirements: &id001
- REQ-016
depends_on: []
required_reading:
- ../kickoff.md#req-016-the-repository-is-llm-first
- ../design.md#delivery-groups
- ../design.md#decisions
tests:
- id: WI-01-T01
  requirements: *id001
  kind: static
- id: WI-01-T02
  requirements: *id001
  kind: unit
  path: ../../../../scripts/docs-contract.test.ts
  selector:
    runner: vitest
    name: msf WI-01-T02
evidence:
  - scenarios: [WI-01-T01]
    revision: "fcce111c4873cc6463bad6af09bfe307f133d0bb"
    date: "2026-12-20"
    environment: "Local container, Node 22.23.5, npm 10.9.9, no database"
    result: pass
    source: "npm run docs:check"
    limitations: "Local run before the planning handoff was added; CI has not run yet."
  - scenarios: [WI-01-T02]
    revision: "fcce111c4873cc6463bad6af09bfe307f133d0bb"
    date: "2026-12-20"
    environment: "Local container, Node 22.23.5, npm 10.9.9, no database"
    result: pass
    source: "npx vitest run -t 'msf WI-0'"
    limitations: "Local run; CI has not run yet."
  - scenarios: [WI-01-T01, WI-01-T02]
    revision: "25e8e5352481c193c6b736b0280332eaeffa2e2e"
    date: "2026-12-20"
    environment: "GitHub Actions ubuntu-latest, Node 22, push to main after PR 1 merged; no database"
    result: pass
    source: "https://github.com/videofactsai/marketing-agents/actions/runs/50673155968/job/156361601174"
    limitations: "CI job 'Lint, typecheck, tests, documentation contract' on the merge commit. The worker's live database check did not run in CI."
---

# WI-01: Repository routes agents through the documentation contract

## Current state

- **Blockers:** None.
- **Next action:** None; merged in PR 1. Awaiting the owner's confirmation.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Implemented by Claude for the owner, who reviews the pull request. Every later agent and contributor is affected.

## What

Delivers REQ-016: AGENTS.md and CLAUDE.md entry points, the Documentation Guide and indexes, the imported version 3 contract with the slice-based grouping rule, templates, the context-handoff skill, the checker with its tests, and CI running lint, typecheck, tests, and `docs:check`. Excludes the review-loop skills from the source repository.

## When

First group. Complete when CI passes on the PG-01 pull request and this plan passes `docs:check`.

## Where

Existing: [AGENTS.md](../../../../AGENTS.md), [docs/README.md](../../../README.md), [feature-contract.md](../../../engineering/documentation/feature-contract.md), [SKILL.md](../../../../.agents/skills/context-handoff/SKILL.md), [docs-contract.ts](../../../../scripts/docs-contract.ts). Planned: `.github/workflows/ci.yml` in this group.

## How

The verbatim import sits in the first commit, verified by its sha256 manifest; this item's diff is edits only. The grouping rule change keeps the seven-step structure so the checker's alignment test still compares contract and skill.

## Testing

### WI-01-T01: The plan passes the documentation checker

- **Preconditions/input:** This initiative's records and generated breakdown.
- **Action:** Run `npm run docs:check`.
- **Expected result:** Exit code 0 with no errors.
- **Implementation/location:** Static check in CI.

### WI-01-T02: Contract grouping steps and the skill stay aligned

- **Preconditions/input:** The edited contract and context-handoff skill.
- **Action:** Run the alignment test.
- **Expected result:** The skill carries the contract's seven grouping steps in order, including the slice rule.
- **Implementation/location:** Vitest in scripts/docs-contract.test.ts. Selector name: `msf WI-01-T02`.

## Delivery

- **Implementation:** Merged. Delivery group: PG-01.
- **Pull request:** [PR 1](https://github.com/videofactsai/marketing-agents/pull/1), merged 2026-12-20 as `25e8e53`.
- **Acceptance verification:** CI passed on the merge commit; see `evidence`.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Planning handoff:** [planning-handoff-2026-12-20.md](../evidence/planning-handoff-2026-12-20.md)
- **Remaining limitations:** None beyond the open decisions in the kickoff.
