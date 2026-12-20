---
document_type: context-handoff
document_version: 1
mode: replace-with-planning-or-audit
date: replace-with-YYYY-MM-DD
branch: replace-with-branch-or-detached-head
revision: replace-with-commit-or-base-commit-plus-working-tree-scope
base: replace-with-comparison-base-ref-and-commit
continuation: replace-with-link-to-the-continuation-item.md
---

# Context Handoff: Replace with the work being handed off

<!--
Copy to docs/work/<initiative>/evidence/<topic>-handoff-<YYYY-MM-DD>.md. Paths are relative to that destination.

Keep the seven second-level headings exactly as written and in this order. Put further structure in third-level headings inside them, written with # marks at the start of the line; underlined headings, HTML heading tags, headings inside quotes or list items, and a second title are rejected. Leave a blank line before a horizontal rule. The checker rejects a missing, renamed, repeated, reordered, added, or empty section, and every guidance comment below counts as empty until real content replaces it.

Front matter:
- mode: `planning` when this handoff accompanies a record written in the same pass; `audit` when it reports on existing work.
- date: the day the inspection ended, as YYYY-MM-DD.
- branch: what `git branch --show-current` returned. On a detached HEAD write `detached`.
- revision: what `git rev-parse HEAD` returned. For uncommitted work, name the base commit and the working-tree scope that was evaluated. It must contain a commit identifier.
- base: the comparison ref, the commit it pointed to, and whether it was fetched in this session. It must contain a commit identifier.
- continuation: a plain relative path (not Markdown link syntax; a #section anchor is allowed) to the exact work item or record where work resumes. When nothing remains, use the initiative entry and say so under Continuation.

A handoff is evidence at one revision. It is not a status source, a requirements source, or permission to start, merge, or deploy anything.
-->

## Context

<!-- Scope and who asked for it; which mode this is and why; worktree state (clean, or the uncommitted changes that were evaluated); environment; what was deliberately left out; and the evidence limits a reader must know before trusting the rest. -->

## Sources and authority

<!-- Each requirement, contract, status, and testing source that was read: its name, an exact link, what it is the authority for, and any conflict or uncertainty. Say which sources are historical. Do not restate their content. -->

## Requirements and work status

<!-- One row per work item, naming the requirements it owns: the canonical status copied from the item's record, what the code and tests show at this revision, the evidence for that, and any disagreement between the two. A requirement has no status of its own; report its owning items'. Suggested columns: Work item and requirements | Canonical status | Observed implementation | Evidence | Discrepancy. Keep proposed, implemented, merged, verified, and deployed apart, and gated behavior where it applies. Report a discrepancy; do not change the owning record's status from here. -->

## Pending work and decisions

<!-- What remains and why; blockers and who can clear them; risks; decisions already made with their source; and open questions, each with the item it blocks. In a version 2 initiative, name the delivery group each pending item belongs to and the order the pending groups merge in, taken from the generated breakdown. -->

## Scenario coverage

<!-- One row per defined scenario. The scenarios of a work item that is planned or deferred and has no evidence may share one row: write the range as WI-05-T01 to WI-05-T04 and link the item's Testing section. Definition links the scenario's heading. Coverage gives the kind (unit, integration, e2e, manual, static) and whether it is implemented, partly implemented, or missing. Evidence names the test file or the recorded run, or says "not run". Gaps says what is still unproven, or "none" with the reason. When no scenarios are defined, keep one row that says so and names the gap. Escape a literal pipe inside a cell as \|. -->

| Scenario | Definition | Expected outcome | Coverage | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |

## Validation log

<!-- Every command or inspection actually run in this session with its result, then what was not run and why. Label earlier results as historical and keep their recorded revision, date, and environment. Structural documentation checks are not product acceptance. -->

## Continuation

<!-- The exact item or record to open next (the same target as `continuation`; an explicitly selected item keeps priority; otherwise, in a grouped initiative, the first planned, in-progress, or blocked item of the earliest group that still has one), the first concrete action there, the reading it requires, and any decision needed before starting. State the stop boundary: what this handoff does not authorize. -->
