# Feature Documentation Templates

Start with the **Documentation Guide** (currently found at [docs/README.md](../../../README.md#task-router)), then the **Feature Documentation Contract** (currently found at [feature-contract.md](../feature-contract.md)). These scaffolds implement the contract; they are not separate policy. Back to **Documentation Maintenance** (currently found at [documentation/README.md](../README.md)).

## Full initiative

Copy the contents of `full/` into `docs/work/<initiative>/`, rename the example item, and fill the documents in this order:

1. **Initiative Entry Template** (currently found at [full/README.md](full/README.md)) — authority, feature references, ordered reading packet, and the `delivery_groups` that say which pull request carries which work items and in what order.
2. **Feature Kickoff Template** (currently found at [full/kickoff.md](full/kickoff.md)) — requirements and acceptance.
3. **Feature Design and Contracts Template** (currently found at [full/design.md](full/design.md)) — shared design and integration contracts.
4. **Work Item Template** (currently found at [full/work-items/wi-01-example.md](full/work-items/wi-01-example.md)) — copy once per independently tracked outcome; preserve stable IDs, give each item that is not yet delivered a tier, assign each item that is not `future` to one delivery group (a `future` item is deferred and has no group), and give each automated test a selector or a command.

The full templates declare `contract_version: 3`. Decide the groups after the items and their dependencies are written, following **Feature Documentation Contract — Delivery groups** (currently found at [feature-contract.md#delivery-groups](../feature-contract.md#delivery-groups)), and give each item its tier by **Feature Documentation Contract — Version 3** (currently found at [feature-contract.md#version-3-tiers-and-test-selectors](../feature-contract.md#version-3-tiers-and-test-selectors)). Existing version 1 and 2 initiatives keep their format until they next plan work; do not convert them as a side effect of other work. To convert one, follow **Feature Documentation Contract — Adopting version 3** (currently found at [feature-contract.md#adopting-version-3](../feature-contract.md#adopting-version-3)).

Run `npm run docs:generate -- docs/work/<initiative>` to create **Work Breakdown** at the initiative's `work-breakdown.md`, and its `features.json`. Commit both. Do not copy or edit a manual status table, and never edit `features.json` by hand. Allocate all implementation, integration, testing, documentation, and rollout obligations among the items.

## Lightweight work

Copy **Lightweight Work Record Template** (currently found at [light/README.md](light/README.md)) into `docs/work/<initiative>/README.md` for a bounded fix, maintenance, or documentation adoption with no active product initiative. It combines the initiative and item metadata and has no separate breakdown. It declares `contract_version: 1`; a record that sets `contract_version: 3` takes only the version 3 test rules: a selector or a command on each automated test, and no tier or groups.

## Supporting scaffolds

- **Feature Entry Template** (currently found at [feature-entry.md](feature-entry.md)) — copy to `docs/features/<area>/README.md` when a feature entry is missing; register it in the **Features Documentation Index** (currently found at [docs/features/README.md](../../../features/README.md)). Do not invent a competing entry when navigation is broken.
- **Validation Evidence Template** (currently found at [evidence.md](evidence.md)) — copy into the owning initiative's `evidence/` directory when results need more space than item metadata. Inline evidence is enough for short runs. It declares `document_type: validation-evidence` and has four fixed sections.
- **Context Handoff Template** (currently found at [handoff.md](handoff.md)) — copy into the owning initiative's `evidence/` directory for a branch, status, or planning handoff. It declares `document_type: context-handoff` and has seven fixed sections. Use it through the **Context Handoff** skill (currently found at [.agents/skills/context-handoff/SKILL.md](../../../../.agents/skills/context-handoff/SKILL.md)), which says what to inspect before writing.

The two typed templates keep their guidance in HTML comments. A section that still holds only its comment is empty to the checker, and the handoff's `replace-` metadata values are rejected, so an unfilled copy cannot pass as a record.

## Filling and checking scaffolds

Paths inside copied files are relative to their intended destination, not this template directory. Replace every `replace-*` value, explanatory instruction, and example title; adjust heading anchors and feature/code references. Select real scenario kinds/locations and record only actual evidence. Templates are intentionally incomplete and must not be treated as passing records or completed work.

Retain required headings even when a concern does not apply, stating why. Requirements, work items, and scenarios use stable IDs. For blocked/deferred items, add `reason`; for confirmed-done, add `confirmation` with date and source. Run `npm run docs:check` after filling the records and regenerating full breakdowns.

## Retired filenames

The numbered project prompts, `EPIC_Template.md`, `task_template.md`, and `SHARED_REQUIREMENTS_TEMPLATE.md` remain short compatibility routers. Their original contents are preserved in **Archived Documentation Templates** (currently found at [legacy-templates/README.md](../../../archive/documentation/legacy-templates/README.md)). Do not follow the old global-context or staged implementation workflow.
