---
contract_version: 3
profile: full
initiative: replace-initiative-slug
feature_refs:
  - ../../features/replace-feature/README.md
required_reading:
  - kickoff.md
  - design.md#orientation
  - work-breakdown.md
delivery_groups:
  - id: PG-01
    title: Replace with what this pull request delivers
    repository: replace-owner/replace-repository
    depends_on: []
    rationale: Replace with why these work items share one pull request, or why this item has a pull request to itself.
---

# Initiative Entry: Replace initiative title

## Goal

Replace with the intended outcome, user impact, and a short scope statement.

## Source authority

- **Feature Entry** (currently found at [replace-feature/README.md](../../features/replace-feature/README.md)) designates current references and their verification limits.
- **Feature Kickoff** (currently found at [kickoff.md](kickoff.md)) owns intended requirements and acceptance.
- **Feature Design and Contracts** (currently found at [design.md](design.md)) owns shared design decisions and proposed contract changes.
- **Work Breakdown** (currently found at [work-breakdown.md](work-breakdown.md)) is generated from work-item metadata and the `delivery_groups` above, together with `features.json`, which holds the same facts for programs. Item files own status, tier, revision-specific evidence, and their one `delivery_group` assignment; this entry owns the list of groups, their order, and the reason for each.

Replace with any known contradictions, unverified implementation/release claims, and the source used to resolve them. Distinguish intent from observed behavior.

## Reading order

Read the designated feature references in `feature_refs`, then the ordered `required_reading` packet:

1. **Feature Kickoff** (currently found at [kickoff.md](kickoff.md)): requirements, scope, and unresolved choices.
2. **Feature Design and Contracts — Orientation** (currently found at [design.md#orientation](design.md#orientation)): shared boundaries and decisions.
3. **Work Breakdown** (currently found at [work-breakdown.md](work-breakdown.md)): see which pull request each item belongs to and the merge order, locate the requested item, and read its required sections and contracts before acting.

An explicitly selected item retains priority. Do not select unrelated work because it is ready or newest. Resolve ambiguous assignments through the Documentation Guide's Task Router.

## Historical sources

Replace with named source links, retained IDs and evidence, and why each is historical. If none, state that no historical work was imported. Historical prompts are not current authorization.
