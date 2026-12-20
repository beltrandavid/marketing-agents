# Documentation Guide

Start here for repository documentation. This guide is shared by humans, Codex, Claude, and Cursor; it defines where documents belong, which records to trust, and how to maintain them. Repository instructions enter through [AGENTS.md](../AGENTS.md) and [CLAUDE.md](../CLAUDE.md).

## Repository context

This repository builds a done-for-you, multi-agent marketing system run by an agency for many client businesses. The [product vision](features/product-vision/README.md) explains its goals, agent roster, platform services, and terminology. It describes intended design; use the relevant feature entries, initiatives, and code to establish implemented behavior.

The operator console is in [apps/web/](../apps/web/), the worker in [apps/worker/](../apps/worker/), and shared contracts in [packages/core/](../packages/core/). Local setup is in the [root README](../README.md#local-development).

## Task Router

Start here after **Repository Guidelines** (currently found at [AGENTS.md](../AGENTS.md)). This section is the single dispatcher for humans, Codex, Claude, and Cursor. Read the exact named documents in the route below, in order. Links used only for navigation or history are not instructions to recursively load every linked document.

### Named entry points

- **Feature Documentation Contract** (currently found at [docs/engineering/documentation/feature-contract.md](engineering/documentation/feature-contract.md)) — authoring, delivery groups, status, acceptance, and validation rules.
- **Features Documentation Index** (currently found at [docs/features/README.md](features/README.md)) — stable feature IDs, aliases, and exact feature entries.
- **Work Documentation Index** (currently found at [docs/work/README.md](work/README.md)) — initiative lookup when the user has not supplied an exact path and the feature entry does not resolve the initiative.
- **Engineering Documentation Index** (currently found at [docs/engineering/README.md](engineering/README.md)) — shared development and integration contracts; open only the categories the selected work requires.
- **Context Handoff** skill (currently found at [.agents/skills/context-handoff/SKILL.md](../.agents/skills/context-handoff/SKILL.md)) — save a plan as documentation (planning mode) or report where existing work stands (audit mode), ending in a handoff with fixed sections.

### Ordered task routes

In this table, each bold entry name refers to its exact linked location above. “Selected entry” means the exact feature or initiative path resolved under the selection rules below.

| Requested task | Read in this order |
| --- | --- |
| Understand existing behavior | **Features Documentation Index** → selected feature entry → that entry's applicable behavior, contract, and testing sources in their listed order → linked code/tests to verify current claims. |
| Audit an initiative or prepare a handoff without implementation | Selected initiative entry → its designated requirements, contracts, status, and testing sources → relevant code/tests and revision evidence. Use the **Context Handoff** skill in audit mode: it adds no requirements and changes no status. |
| Plan a new feature or material behavior change | **Feature Documentation Contract** → **Features Documentation Index** → selected feature entry and its applicable references (or establish a genuinely new feature entry) → applicable shared contracts → create kickoff and design → define work items, group them into pull requests, and generate breakdown. |
| Save an implementation plan as documentation | **Context Handoff** skill in planning mode → the route above for a new feature or material change, or the small-fix route below → the full or lightweight record that route requires → one handoff. A plan is saved as the record the contract requires, never as a handoff alone. |
| Continue an initiative | **Feature Documentation Contract** → selected initiative entry → its designated feature references → kickoff/design orientation sections → generated breakdown → selected work item → its ordered `required_reading` document/section links. |
| Make a small fix or maintenance change | **Feature Documentation Contract — Lightweight record** ([exact section](engineering/documentation/feature-contract.md#lightweight-record)) → selected feature references → applicable existing lightweight record or new lightweight record. |
| Change schema, data, migrations, or code that alters transaction scope, writes, locking, conflict handling, or retries | **Database Guide** ([docs/engineering/database.md](engineering/database.md)) → the route above for the size of the change. |

### Selection and stopping rules

1. An explicit user-selected feature, initiative, or work-item path takes precedence. For an item, read its parent initiative entry and required context; do not rediscover a different initiative.
2. Otherwise resolve a feature by its unique ID/alias in the Features Documentation Index, then match the initiative by its stated scope. The Work Documentation Index is a lookup fallback, not a source of task priority. If multiple candidates remain, present their exact names/paths and ask; do not choose the newest record.
3. Select a work item only when specified or clearly implied by the request. Being unblocked or next in a dependency list does not authorize unrelated work. If nothing identifies an item, clarify the intended work.
4. Inspect registry aliases, existing sources, and relevant code before declaring a feature absent. Repair a broken entry link; do not silently create a competing source. Cross-feature work has one owning initiative linked from all affected feature entries.
5. Follow only the reading list for the selected task/item. Read a linked section where an anchor is provided. Ordinary back-links and historical-source links are navigation, not `required_reading` dependencies. Stop expanding once the item, authoritative requirements, applicable contracts, tests, blockers, and evidence limits are established.
6. Missing or conflicting authority is an explicit documentation gap. Record the conflict and verify code/tests before claiming current behavior.

## Where documents belong

| Location | Question it answers | Contents |
| --- | --- | --- |
| `docs/features/<area>/` | How does this feature work? | Durable behavior and requirements references, current architecture, reusable test scenarios. |
| `docs/engineering/` | How do we develop, test, and operate the system? | Shared architecture conventions, database rules, operations, security, documentation tooling and templates. |
| `docs/work/<initiative>/` | What are we changing, and where does that effort stand? | Proposed requirements, implementation plans, decisions, progress, handoffs, review findings, revision-specific test evidence. |

Keep useful READMEs beside code, scripts, fixtures, and tests when they explain those artifacts. Keep tool-discovered instructions and skills in their required locations; do not move them into ordinary documentation.

## Feature versus initiative

- “What may the discovery agent store about a contact, and why?” belongs in the feature reference.
- “Add a source registry and enrich organizations through it” belongs in the initiative plan.
- “What scenarios should always be tested?” belongs in the feature testing reference.
- “The focused tests passed on this commit” belongs in the initiative's evidence.

A proposed design is not automatically the implemented architecture. A test result belongs to its recorded revision, environment, and date.

## Documentation lifecycle

1. **Find context.** Follow the [Task Router](#task-router) for the user-requested task. Record conflicting or unverified claims in the responsible initiative.
2. **Start work.** Apply the Feature Documentation Contract. New full initiatives require `README.md`, `kickoff.md`, `design.md`, generated `work-breakdown.md` and `features.json`, and `work-items/`, and declare the delivery groups that say which pull request carries which work items. Small fixes use the single-`README.md` lightweight profile.
3. **Implement.** In full initiatives, work-item metadata owns status and the breakdown is generated; in lightweight records, the single record owns status. Retain decisions, blockers, and acceptance evidence there. Link to requirements instead of copying them.
4. **Deliver.** Update the feature reference to describe the resulting implementation and reusable test scenarios. Separate implemented, merged, deployed, gated, and verified behavior when those distinctions matter.
5. **Close.** Mark the initiative completed only according to its recorded acceptance requirements. Keep plans, handoffs, and test runs in `work/` as history.

## Authority and freshness

- This guide owns documentation placement and lifecycle. Repository instructions still govern coding, safety, and delivery. Historical prompts are context, not fresh authorization.
- For contract-adopted work, kickoff owns intended requirements, design owns shared change contracts, and work items own execution status; the breakdown is a generated view.
- Do not infer a requirement is shipped from its folder, filename, or last-updated date.

## Indexes and update rules

Each directory index explains its purpose, links back to this guide, and lists its documents or child indexes. Name each document explicitly, followed by its exact linked current location and when to read it. For a new feature area, create a small feature-entry `README.md` first and register its stable ID and unique aliases in the Features Documentation Index. Use relative Markdown links and descriptive lowercase hyphenated file names.
