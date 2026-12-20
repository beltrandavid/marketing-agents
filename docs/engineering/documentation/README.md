# Documentation Maintenance

Start with the **Documentation Guide** (currently found at [docs/README.md](../../README.md#task-router)). It owns the deterministic task routes and placement policy. Back to **Engineering Documentation Index** (currently found at [docs/engineering/README.md](../README.md)).

## Active authoring references

1. **Feature Documentation Contract** (currently found at [feature-contract.md](feature-contract.md)) — full/light profiles, document responsibilities, requirements, status, testing, and evidence. Version 3, with tiers, test selectors, and a generated `features.json`, is the format for new full initiatives.
2. **Feature Documentation Templates** (currently found at [templates/README.md](templates/README.md)) — copyable scaffolds matching that contract.
3. **Migrate Feature Documentation** skill (currently found at [.agents/skills/migrate-feature-docs/SKILL.md](../../../.agents/skills/migrate-feature-docs/SKILL.md)) — adopt the selected feature/resumed initiative without rewriting unrelated history, or move one adopted initiative to contract version 3.
4. **Context Handoff** skill (currently found at [.agents/skills/context-handoff/SKILL.md](../../../.agents/skills/context-handoff/SKILL.md)) — save a plan as a contract record, or hand off existing work, with a fixed-section handoff.

## Changes to the contract

- **Documentation Contract Version 3 Initiative** (currently found at [docs/work/docs-contract-v3/README.md](../../work/docs-contract-v3/README.md)) — contract version 3 (tiers, test selectors, tier-ordered breakdowns, generated `features.json`), implemented in its first pull request (see the initiative for current delivery status), and the planned open-PR checker `docs:pr-check` with its advisory CI comment.
- **Shared Agent Skills Initiative** (currently found at [docs/work/shared-agent-skills/README.md](../../work/shared-agent-skills/README.md)) — contract version 2 (delivery groups and merge order), typed handoffs and validation records, and the planned move of this contract's tooling into a private package.
- **Documentation Contract Initiative** (currently found at [docs/work/documentation-contract/README.md](../../work/documentation-contract/README.md)) — the version 1 contract, validator, and migration skill.

## Historical lookup

- **Documentation Migration Map** (currently found at [migration-map.md](migration-map.md)) — original paths and their preserved destinations.
- **Archived Documentation Templates** (currently found at [legacy-templates/README.md](../../archive/documentation/legacy-templates/README.md)) — superseded instructions retained as evidence.
- **Legacy Skeleton Routers** (currently found at [skeletons/README.md](skeletons/README.md)) — compatibility links; not a second authoring workflow.
