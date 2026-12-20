---
document_type: context-handoff
document_version: 1
mode: planning
date: 2026-12-20
branch: pg-01-bootstrap
revision: fcce111c4873cc6463bad6af09bfe307f133d0bb
base: origin/main at 70e4ef31896642b2fb3c93677a22968e4304a25a, pushed in this session
continuation: ../work-items/wi-01-llm-first-repository.md
---

# Context Handoff: Marketing System Foundation planning

## Context

The owner asked on 2026-12-20 to step back from the discovery-only B2B lead generation spec and design the whole multi-agent marketing system, then to build it in a new LLM-first repository that reuses the context-handoff skill and documentation contract version 3 from `videofactsai/portfolio-paths`, with fewer, larger pull requests. This is a planning-mode handoff: the initiative records were written in the same pass. The worktree at the recorded revision was clean; the evidence entries on WI-01 and WI-02 and this handoff were added afterwards in the same branch. Environment: a cloud container with Node 22 and no database, so nothing touching Postgres has run. Legal and sender-rule statements in the kickoff come from model knowledge and are unverified.

## Sources and authority

- **Feature Kickoff** ([kickoff.md](../kickoff.md)) — authority for requirements REQ-001 to REQ-024, scope, and open decisions.
- **Feature Design and Contracts** ([design.md](../design.md)) — authority for architecture, invariants, delivery-group reasoning, and decisions, including the slice-based grouping rule.
- **Product Vision** ([README.md](../../../features/product-vision/README.md)) — durable description of the agent roster, platform services, shared contracts, and default autonomy. Intended design only.
- **Work Breakdown** ([work-breakdown.md](../work-breakdown.md)) — generated status and merge order.
- **B2B Lead Generation specification** ([sources/2026-12-20-b2b-lead-generation-spec.md](../sources/2026-12-20-b2b-lead-generation-spec.md)) — historical; detailed behavior source for WI-06 and WI-07. Its no-outreach boundary is superseded.
- **Feature Documentation Contract** ([feature-contract.md](../../../engineering/documentation/feature-contract.md)) — authoring rules, as locally amended for delivery groups.

## Requirements and work status

| Work item and requirements | Canonical status | Observed implementation | Evidence | Discrepancy |
| --- | --- | --- | --- | --- |
| WI-01 (REQ-016) | in-progress | Contract, router, indexes, skill, checker, and CI workflow present on the branch | Local `docs:check` and the alignment test passed at the recorded revision | CI not yet run |
| WI-02 (REQ-016) | in-progress | Workspace scaffold present; lint, typecheck, tests, and `next build` pass locally | Local runs at the recorded revision | CI not yet run; worker database check not run (no database) |
| WI-03 to WI-12 (REQ-001 to REQ-015) | planned | Not implemented | None | None |
| WI-13 to WI-20 (REQ-017 to REQ-024) | deferred | Not implemented | None | None |

Nothing is merged or deployed.

## Pending work and decisions

Merge order from the generated breakdown: PG-01, then PG-02, then PG-03 and PG-04 in parallel, then PG-05, then PG-06. WI-01 and WI-02 are in PG-01; WI-03 to WI-05 in PG-02; WI-06 and WI-07 in PG-03; WI-08 and WI-09 in PG-04; WI-10 and WI-11 in PG-05; WI-12 in PG-06. WI-13 to WI-20 are deferred and have no group.

Open decisions, from the kickoff:

- Second tenant: decided later the same day, the owner's marketing agency (car dealership third).
- Data-vendor budget: decided later the same day, a hard cap of $100 a month.
- Hosting: console on Vercel decided; worker and database hosts proposed in sources/2026-12-20-infrastructure-research.md — blocks deployment, not local work.
- Outreach sending stack: separate outreach domains per tenant decided; providers proposed in the infrastructure research — blocks WI-09's live email adapter and WI-11 live sending.

Decisions made: slice-based delivery groups, no legacy exemption, the stack, DBOS and the Claude Agent SDK, Drizzle, and default autonomy, all recorded in the design's Decisions.

## Scenario coverage

| Scenario | Definition | Expected outcome | Coverage | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| WI-01-T01 | [WI-01 Testing](../work-items/wi-01-llm-first-repository.md#testing) | `docs:check` passes | static, implemented | Local run at the recorded revision | CI run pending |
| WI-01-T02 | [WI-01 Testing](../work-items/wi-01-llm-first-repository.md#testing) | Skill carries the contract's grouping steps | unit, implemented | Local Vitest run at the recorded revision | CI run pending |
| WI-02-T01 | [WI-02 Testing](../work-items/wi-02-workspace-scaffold.md#testing) | Valid configuration loads | unit, implemented | Local Vitest run at the recorded revision | CI run pending |
| WI-02-T02 | [WI-02 Testing](../work-items/wi-02-workspace-scaffold.md#testing) | Invalid configuration refused without leaking secrets | unit, implemented | Local Vitest run at the recorded revision | CI run pending |
| WI-02-T03 | [WI-02 Testing](../work-items/wi-02-workspace-scaffold.md#testing) | Lint and typecheck pass | static, implemented | Local run at the recorded revision | CI run pending |
| WI-03-T01 to WI-12-T02 | Testing sections of [WI-03](../work-items/wi-03-tenancy-contracts-entities.md#testing) through [WI-12](../work-items/wi-12-measurement-report.md#testing) | As defined per scenario | unit, integration, and manual; planned, not implemented | not run | All unproven until their groups are built |
| WI-13-T01 to WI-20-T01 | Testing sections of the deferred items, such as [WI-13](../work-items/wi-13-paid-media.md#testing) | Item is planned before work starts | manual; planned | not run | Deferred by decision |

## Validation log

- Read before writing: the whole Feature Documentation Contract, the templates README, the full and handoff templates, and the context-handoff skill.
- Profile: full, `contract_version: 3`, because the work spans shared contracts, several features, and several pull requests.
- Every requirement REQ-001 to REQ-024 maps to at least one work item and scenario; REQ-017 to REQ-024 map to deferred items.
- Delivery groups PG-01 to PG-06 are declared; the generated order is PG-01, PG-02, PG-03 and PG-04, PG-05, PG-06, as intended. Every planned or in-progress item has a group; deferred items are `future` with no group; every undelivered item has a tier and a selector on each automated scenario.
- `npm run docs:generate -- docs/work/marketing-system-foundation` regenerated the breakdown and `features.json`.
- `npm run docs:check` passed before this handoff was added and is re-run with it before push.
- `npm run lint`, `npm run typecheck`, `npx vitest run` (200 tests passed), and `next build` for the web app ran locally at the recorded revision.
- Not run: the worker against a real database, Docker Compose, and CI. Structural checks are not product acceptance.
- This handoff declares `document_type: context-handoff`, has the seven sections in order, and its continuation opens WI-01.

## Continuation

Open [WI-01](../work-items/wi-01-llm-first-repository.md). First action: get the PG-01 pull request through CI and review, then record CI evidence on WI-01 and WI-02 at the merged head. After PG-01 merges, the next group in order is PG-02, starting with WI-03; read its required reading and the Database Guide before writing the first migration. Resolve the open decisions before the items they block. This handoff does not authorize merging, deploying, sending messages, or spending money.
