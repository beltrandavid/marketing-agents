# Documentation Maintenance

Start with the **Documentation Guide** (currently found at [docs/README.md](../../README.md#task-router)). It owns the task routes and placement policy. Back to **Engineering Documentation Index** (currently found at [docs/engineering/README.md](../README.md)).

## Active authoring references

1. **Feature Documentation Contract** (currently found at [feature-contract.md](feature-contract.md)) — full and light profiles, document responsibilities, requirements, delivery groups, status, testing, and evidence. Version 3, with tiers, test selectors, and a generated `features.json`, is required for every new full initiative. Existing full initiatives on version 1 or 2 stay valid until work is added to them, when they adopt version 3.
2. **Feature Documentation Templates** (currently found at [templates/README.md](templates/README.md)) — copyable scaffolds matching that contract.
3. **Context Handoff** skill (currently found at [.agents/skills/context-handoff/SKILL.md](../../../.agents/skills/context-handoff/SKILL.md)) — save a plan as a contract record, or hand off existing work, with a fixed-section handoff.

## Origin and local changes

The contract, templates, skill, and checker (`scripts/docs-contract.ts`) were imported unchanged from `videofactsai/portfolio-paths` at commit `5072fb2` in this repository's first commit. Local changes since then:

- Delivery groups favor fewer, larger pull requests grouped by shippable slice. See **Feature Documentation Contract — How to decide the groups** (currently found at [feature-contract.md#how-to-decide-the-groups](feature-contract.md#how-to-decide-the-groups)).
- The legacy-initiative inventory and the migration skill were removed, because this repository has no legacy documentation.
