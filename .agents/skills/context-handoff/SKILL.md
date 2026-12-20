---
name: context-handoff
description: Save a plan as repository documentation, or hand off existing work, by following the documentation specification. A saved plan groups its work items into pull requests and gives the order they merge in. Both modes end in a revision-specific Context Handoff with seven fixed sections. Use when asked to plan new work and write it down, save an implementation plan, decide how work splits into pull requests, audit status, or prepare a handoff. Does not implement product changes or migrate unrelated documentation.
---

# Context Handoff

Write a handoff that the next person or agent can act on without the conversation that came before it. Every handoff has the same seven sections and records the branch, revision, and comparison base it was written at. A handoff is evidence at that revision. It is never a second place to edit status, a requirements source, or permission to start, merge, or deploy anything.

## The documentation specification governs both modes

The **Feature Documentation Contract** (currently found at [docs/engineering/documentation/feature-contract.md](../../../docs/engineering/documentation/feature-contract.md)) is the specification for every record this skill writes. Its templates are the current format. Three rules follow, and none is optional:

- **Read it before you write.** Planning mode reads the whole contract and each template it will copy. Audit mode reads the contract's Handoffs and typed records section and the handoff template, and more of the contract as the audited records require. Do not write from memory of an earlier initiative, and do not copy another initiative's files as a starting point.
- **Write only the records it defines.** A plan is saved as a full initiative or a lightweight record, never as a free-form plan file, a chat summary, or a handoff alone. A handoff is the typed Context Handoff, never a document with sections of your own choosing. If the user asks for a different shape, say that it departs from the specification and what the specification would produce, and write the different shape only if they then confirm it.
- **Prove it before you report.** Run the generator and the checker as described under [Validate before reporting](#validate-before-reporting), and record the specification checklist there in the handoff's Validation log.

## Choose the mode first

| The request | Mode | Required output |
| --- | --- | --- |
| Plan new work, or save an implementation plan | `planning` | The full or lightweight record that the documentation specification requires for that work, plus one handoff. |
| Audit status, or hand off existing work | `audit` | One handoff that references the existing authoritative documents. |

A request that could be read either way is an audit unless the user asked for a plan or new requirements to be written down. Audit mode adds no requirements, changes no status, and migrates nothing. If the user wants both, audit first and then plan the remainder; write one handoff at the end and record it as `planning`.

Neither mode writes product code or tests.

## Planning mode: read the specification before writing

Read these in order before creating any file. Do not write the record from memory of an earlier initiative or by copying another initiative's files; the templates are the current format.

- **Repository Guidelines** (currently found at [AGENTS.md](../../../AGENTS.md)), then the **Documentation Guide — Task Router** (currently found at [docs/README.md](../../../docs/README.md#task-router)). Follow its route for planning a new feature or material change, or for a small fix.
- **Feature Documentation Contract** (currently found at [docs/engineering/documentation/feature-contract.md](../../../docs/engineering/documentation/feature-contract.md)), all of it. It decides the profile, the required documents and sections, how requirements and scenarios are written, and how work items are grouped into pull requests.
- **Feature Documentation Templates** (currently found at [docs/engineering/documentation/templates/README.md](../../../docs/engineering/documentation/templates/README.md)), and each template you are about to copy, including the **Context Handoff Template** (currently found at [docs/engineering/documentation/templates/handoff.md](../../../docs/engineering/documentation/templates/handoff.md)).

The router adds reading of its own: the Features Documentation Index, the selected feature or engineering entry, and the shared contracts the change touches. Read those too. If the Task Router sent you here, do not read it a second time.

Then write the record the contract requires:

- Choose the full or lightweight profile by the contract's rules, not by how long the plan is.
- Put everything the next reader must honor into the record. Requirements and acceptance go in the kickoff, shared decisions in the design, and each outcome in a work item with concrete scenarios. For a lightweight record, they go in the single record. The handoff points to these; it does not carry them.
- Say where the plan came from in the kickoff's Changes to requirements. If the plan's text is stored nowhere else, keep it in the initiative as a dated source file and link it under Historical sources.
- When the plan leaves a material choice open, or does not match what the repository contains, ask the user if they are available and the answer changes what you write. Otherwise save the plan with the choice under the kickoff's Open decisions, naming the items it blocks. Do not settle it yourself.
- For a full initiative, group the work items into pull requests and order them, as described in the next section. A plan saved without its groups is incomplete.
- Give new work the status `planned` unless work was actually done and its evidence is recorded. `planned` covers an item waiting for its turn or its dependencies. An item whose dependencies are met and that is held only by an open decision or an outside action is `blocked`, with a `reason` naming what holds it. Saving a plan does not start it.
- For an item that will change the database, put the database guides the Task Router names in that item's `required_reading`, and read enough of them now to write concrete scenarios.
- Keep existing initiatives as dependency or historical sources. Link them; do not copy their status or mark their open work complete.
- Add the initiative to the Work Documentation Index and link it from each affected feature entry, or engineering entry for internal work. These links are part of saving the plan.
- Write the handoff described below, in `planning` mode, before generating the breakdown. The generator checks every link in the record and stops at a link to a file that does not exist yet; links to the files it generates, `work-breakdown.md` and, in version 3, `features.json`, are the exceptions. Then generate, run the check, and complete the handoff's Validation log with what ran. The handoff's continuation is the first work item a later assignment would start.

## Planning mode: group the work into pull requests and order them

Every full initiative you write or extend says which pull request delivers each work item and which pull request merges first. Do this after the work items and their `depends_on` are written, not before. The contract's [Delivery groups](../../../docs/engineering/documentation/feature-contract.md#delivery-groups) section is the authority; this is the same procedure, so that it is applied every time.

**The goal.** This repository favors shipping speed. Aim for the fewest pull requests that each deliver one working, end-to-end slice, while every hard change can still be found and reviewed with focus. Several demanding items may share a slice when they only make sense together. Only hard-to-reverse work that other slices depend on gets a pull request of its own.

**How to decide the groups.** Work through these in order:

- **Judge what each item asks of a reviewer.** Judge by what a person must read and reason about, not by file or line count. *Mechanical* work is moved, renamed, copied, or generated content that a recorded check can prove, however large. *Routine* work is small and well understood, including a small change that follows an established pattern even when it touches permissions, credentials, or data. *Demanding* work is complex (intricate logic, concurrency, recovery or rollback paths, a boundary other work relies on, anything hard to reverse) or large (a lot of new hand-written code). When an item still fits two descriptions, the more demanding one applies.
- **Group demanding items by the slice they ship.** Demanding items that together deliver one working capability share a pull request, with their tests and documentation. Keep one alone only when it is hard to reverse and other slices depend on it. Unrelated demanding work goes in its own slice. Name the parts the reviewer must read most closely, in reading order.
- **Keep mechanical change apart from edits to the same content.** Move or import first and change afterwards, so the later diff shows only the real edits. Name the check that proves the mechanical change. Generated output that must ship with its source stays with that source.
- **Bundle routine items until the pull request is worth a review cycle,** related or not. Bundle only items that land in the same repository, can be released together, and will be ready at about the same time. Leave out an item that waits on outside facts, an operator action, or an open decision.
- **Keep each group's diff as small as its items allow.** Leave opportunistic cleanup out unless the cleanup is the work item.
- **Derive the order from the work-item dependencies.** A group depends, directly or through other groups, on every group that holds something its own items depend on. Add any other dependency only for a real merge-order constraint, and say why. Groups with no dependency path between them can be reviewed and merged in either order.
- **Write the reason down.** Each group's `rationale` says why these items share a pull request or why this item is alone, what the reviewer should read most closely, and for a mechanical group how it is verified.

There is no line-count limit. The test is that the group ships something that works end to end and a reviewer guided by the rationale can find and focus on its hardest parts. Split a group only when its parts ship independently and keeping them together would bury a hard-to-reverse change. Merge a group that delivers nothing working on its own into a neighbor, when the rules above allow one, but never a mechanical change into the group that edits the same content.

**What to write.** The initiative entry owns the groups and their order; each work item owns its one assignment:

```yaml
# README.md front matter
contract_version: 3
delivery_groups:
  - id: PG-01                       # planning identifier, not a GitHub pull request number
    title: What this pull request delivers
    repository: owner/name          # one repository per group
    depends_on: []                  # the groups that must merge first
    rationale: Why these items share a pull request, or why this one is alone.
```

```yaml
# each work item's front matter
tier: mvp                           # mvp, fast-follow, or future
delivery_group: PG-01
tests:
  - id: WI-01-T01
    requirements: [REQ-001]
    kind: unit
    selector:                       # or command: "<shell command run from the repository root>"
      runner: vitest                # vitest, playwright, or python-unittest
      name: "msf WI-01-T01"     # initiative prefix, then the scenario ID
```

**Tiers and tests.** Plan a new full initiative in contract version 3, as the contract's [Version 3](../../../docs/engineering/documentation/feature-contract.md#version-3-tiers-and-test-selectors) section describes. Give every work item a `tier`: `mvp` for the minimum product, `fast-follow` for what ships soon after it, `future` for work recorded but not planned now. A group's members share one tier, and a group depends only on groups of the same or an earlier tier. A `future` item is `deferred`, with a reason, and has no group. Give every `unit`, `integration`, or `e2e` scenario a `selector`, the runner and the literal test name it lists (a Playwright spec outside the default config's `testDir` also names its `config`), or a `command` only when no supported runner can list it; the command contains the scenario's `path`. Manual and static scenarios take neither. Start each planned test's title with the initiative prefix and its scenario ID, such as `msf WI-01-T01`, and use that as the selector's name, so the selector finds it and no imported test with the same ID collides. For `python-unittest`, whose test IDs cannot contain hyphens, start the test method's name with the lower-case form, such as `test_wi_10_t01`, and use that as the name.

**The order.** Never author the merge order by hand: no step number or sequence is written into the entry, a work item, or the design as the authority. Run `npm run docs:generate -- docs/work/<initiative>`: the breakdown lists the groups in merge order with a step number, and groups that share a step can proceed in parallel. The checker rejects a group order that a work-item dependency contradicts, a cycle, an empty or duplicate group, a planned, in-progress, or blocked item with no group, a group with members of several tiers, and a group that depends on a later tier. For version 3 the generator also writes `features.json`; commit it with the breakdown. Read the generated order back and confirm it is the order you intend; if it is not, the dependencies are wrong, so fix those. A handoff reports the order by copying it from the generated breakdown and naming the breakdown as its source.

**Adding work to an existing initiative.** If the initiative is on `contract_version: 1` or `2`, move it to version 3 by the contract's [Adopting version 3](../../../docs/engineering/documentation/feature-contract.md#adopting-version-3) steps. A version 1 initiative first adopts delivery groups by the [version 2 adoption steps](../../../docs/engineering/documentation/feature-contract.md#adopting-delivery-groups-in-an-existing-initiative): declare groups for the work still to be delivered and assign every planned, in-progress, or blocked item. Then give every item that is not delivered (neither `done-awaiting-confirmation` nor `confirmed-done`) a tier and each automated test on those items a selector or a command. Delivered work and existing evidence stay as they are; evidence recorded before merging `main` is re-recorded at the merge commit. Record the adoption, and any regrouping, in the design's Decisions.

**Lightweight records** are one change in one pull request and declare no groups and no tiers. A lightweight record on `contract_version: 3` gives each automated scenario a selector or a command.

**Recording the pull request.** Once a group's pull request exists, each member's Delivery names it on one labelled line, `- **Pull request:** <full URL>`, as the contract's [Recording a pull request](../../../docs/engineering/documentation/feature-contract.md#recording-a-pull-request) describes. Any other URL there is a mention.

**In the handoff,** name the delivery group of each pending item under Pending work and decisions, or state that a deferred item has no group, and under Continuation name the item to open next. An explicitly selected or assigned item stays the continuation. When none is selected, name the earliest group in the generated order that still has planned, in-progress, or blocked items, and the first of those items to start. A deferred or completed item is never the default continuation.

## Audit mode: resolve the reading packet

Start with **Repository Guidelines** (currently found at [AGENTS.md](../../../AGENTS.md)), then the **Documentation Guide — Task Router** (currently found at [docs/README.md](../../../docs/README.md#task-router)). Honor the requested initiative or item path and its parent entry. Otherwise resolve scope through the named feature registry; ask when several initiatives remain plausible. Do not choose requirements by newest filename, branch-name similarity, or old continuation prompts.

Before writing, read **Feature Documentation Contract — Handoffs and typed records** (currently found at [feature-contract.md#handoffs-and-typed-records](../../../docs/engineering/documentation/feature-contract.md#handoffs-and-typed-records)) and the **Context Handoff Template** (currently found at [docs/engineering/documentation/templates/handoff.md](../../../docs/engineering/documentation/templates/handoff.md)). The rest of the contract is needed only to interpret the records you are auditing.

Read the selected requirements, contracts, work-item metadata, and testing sources. Follow ordered `required_reading` for adopted records and designated sources for legacy records. An audit may read legacy sources without migrating them; adoption applies when implementing resumed legacy work, not as an incidental expansion of a handoff request.

How far to read depends on what was selected. For one work item, read its `required_reading` and the evidence it cites. For a whole initiative, read the kickoff, the design, the generated breakdown, every work item, and the most recent handoff or evidence record each item cites. Stop there unless a discrepancy needs more.

If authority is missing or conflicting, record the exact candidates and the uncertainty. Do not invent requirements or silently promote a historical claim. Use scoped `rg` searches only to resolve missing links or locate implementation evidence after reading the entry.

## Both modes: establish the revision

Inspect the current branch, HEAD, worktree changes, and the requested base. Use the repository's available base or default branch when none was specified, preferring the remote-tracking ref over a local branch of the same name, which may be stale; record it and any comparison limitation. Do not assume every repository uses `origin/main` or that remote state is fresh; say whether the base was fetched in this session.

These go in the handoff's front matter as `branch`, `revision`, and `base`:

- `branch` is the branch name. On a detached HEAD write `detached`; the commit is already in `revision`.
- `revision` is the full commit identifier. For uncommitted work it is the base commit plus the working-tree scope that was evaluated. A date or “latest” is not a revision.
- `base` is the comparison ref, the commit it pointed to, and whether it was fetched in this session, for example `origin/main at <commit>, not fetched in this session`. If a second comparison matters, such as the commit that merged the work, describe it under Context.

## Both modes: compare the work with its requirements

Compare the changes with the selected requirements and relevant tests. For each work item, record its canonical status, the observed implementation, pending work and why, blockers, and evidence paths or commits. A requirement has no status of its own: name the work items that own it and report theirs. Keep these states apart wherever they differ: proposed work, implemented code, merged changes, verified acceptance, and deployment, and gated behavior where a flag or setting applies.

For work that includes a database change, read the **Database Guide** (currently found at [docs/engineering/database.md](../../../docs/engineering/database.md)) and report evidence per migration file, with local, integrated, deployed, and externally observed results kept apart. When no database change exists yet, as in most planning handoffs, say so in one line.

Running tests is optional. Run the cheap, read-only checks that bear on the status you report, such as the focused tests an item names. Do not run a check that rewrites tracked files, needs credentials, or touches a hosted or shared environment. The steps under Validate before reporting are not optional checks and still apply, including `npm run docs:generate` in planning mode. Record what ran and what did not.

For full initiatives, take status from work-item metadata and the generated breakdown. For lightweight work, take it from the single record. For legacy work, preserve its designated ledger and identifiers. If the code disagrees with the recorded status, report the discrepancy. Do not invent replacement status labels, and in audit mode do not edit the ledger.

## Both modes: audit scenario coverage

Use the **Feature Documentation Contract** (currently found at [docs/engineering/documentation/feature-contract.md](../../../docs/engineering/documentation/feature-contract.md)) to interpret adopted records:

- Full initiatives define scenarios in work-item sections, with IDs declared in their `tests` metadata. Lightweight records define scenarios in the same record. A separate scenario-suite file is not required.
- Follow linked reusable feature scenarios and substantial evidence where the selected item requires them. For legacy work, inspect its designated standalone scenario or test-plan documents, or record that definitions are absent or partial.
- Map each defined scenario to unit, integration, E2E, manual, or static validation. Distinguish implemented, partly implemented, and missing coverage, and say when coverage was a one-time run and not a repeatable test. Manual scenarios need execution evidence, not an automated test file.
- Separate coverage from results. Claim that a test passed in this session only when it actually ran. Earlier evidence keeps its recorded revision, environment, date, result, and limitations.

In planning mode the scenarios are the ones you just defined, and their coverage is normally “planned, not implemented”. Say that plainly rather than leaving the table thin.

Give each scenario of started or finished work its own row. The scenarios of a work item that is `planned` or `deferred` and has no evidence may share one row: write the range as `WI-05-T01 to WI-05-T04`, link the item's Testing section in the Definition cell, and name the kinds the range covers.

## Write the handoff

Copy the **Context Handoff Template** (currently found at [docs/engineering/documentation/templates/handoff.md](../../../docs/engineering/documentation/templates/handoff.md)). For a full adopted initiative, place the handoff under its `evidence/` directory as `<topic>-handoff-<YYYY-MM-DD>.md`. The topic names what is handed off: a work item, a pull request, `planning` for a planning-mode handoff, or `status` for a whole initiative. If that name is taken for the day, add a short suffix. For lightweight or legacy work, use the initiative's existing evidence location or a sibling dated handoff.

Fill the front matter with what you observed: `mode`, `date`, `branch`, `revision`, `base`, and `continuation`. Write `continuation` as a plain relative path to the exact work item or record where work resumes, for example `../work-items/wi-04-example.md`. A `#section` anchor is allowed; Markdown link syntax is not. Keep `document_type: context-handoff` and `document_version: 1`.

Keep the seven second-level headings exactly as the template has them, in this order, and put real content under each. Use third-level headings for further structure. Do not add, rename, or number the second-level headings. Write every heading with `#` marks at the start of its line, and leave a blank line before a horizontal rule: an underlined heading, an HTML heading tag, a heading inside a quote or list item, or a second title would render as a section the checker cannot see, and is rejected.

1. **Context** — scope and who asked, the mode and why, worktree state, environment, what was left out, and the evidence limits a reader must know first.
2. **Sources and authority** — each requirement, contract, status, and testing source that was read, with an exact link, what it is the authority for, and any conflict or uncertainty.
3. **Requirements and work status** — per work item, with the requirements it owns: canonical status from the item's record, observed implementation at this revision, evidence, and discrepancies.
4. **Pending work and decisions** — what remains and why, the delivery group of each pending item (a deferred item may have no group) and the order those groups merge in, blockers, risks, decisions made, and open questions with the items they block.
5. **Scenario coverage** — one table with the columns `Scenario`, `Definition`, `Expected outcome`, `Coverage`, `Evidence`, `Gaps`, one row per scenario, every cell filled.
6. **Validation log** — the commands and inspections actually run with their results, what was not run and why, and which results are historical.
7. **Continuation** — the exact item or record to open next (the explicitly selected item when there is one; otherwise, in a grouped initiative, the first planned, in-progress, or blocked item of the earliest group that still has one), the first action there, the reading it needs, any decision needed first, and what this handoff does not authorize.

Do not rewrite historical evidence, and do not restructure an older handoff to match this format. When the work moves on, write a new handoff.

Link the new handoff from the owning item or record so the next reader finds it; canonical status stays in its designated source. In audit mode that link is the only edit to an existing record this skill allows. If the user asked for no other changes, leave the link out and say under Continuation that the handoff is unlinked and where a link belongs.

## Validate before reporting

- In planning mode for a full initiative, run `npm run docs:generate -- docs/work/<initiative>`.
- Run `npm run docs:check`. It checks the handoff's sections and their order, that each has content, the front matter's shape, that `revision` and `base` name a commit, that `continuation` resolves, and the shape of the coverage table, along with the rest of the documentation contract.
- The check cannot tell whether a scenario row is missing, whether the revision is the one you inspected, or whether a statement is true. Compare the coverage table with the scenarios the records define, and open the continuation target to confirm it is the item you mean.

Then record this specification checklist in the handoff's Validation log, one line each, with what you observed:

- Which contract sections and templates were read before writing.
- Planning mode: the profile and `contract_version` chosen and why; that every requirement maps to a work item and scenario; and, for a full initiative, the delivery groups, the generated merge order, that planned, in-progress, and blocked items have a group; that future items are deferred and ungrouped; and that every item not yet delivered (neither `done-awaiting-confirmation` nor `confirmed-done`) has a tier and a selector or command on each automated scenario.
- Audit mode: that no requirement, status, or generated breakdown changed.
- The handoff declares `document_type: context-handoff`, has the seven sections in order, and its `continuation` opens the intended item.
- The result of `npm run docs:generate` where it applies, and of `npm run docs:check`.

Report validation failures as they are. Do not mark work confirmed, or describe a recommendation as authorized, to make the handoff look finished.
