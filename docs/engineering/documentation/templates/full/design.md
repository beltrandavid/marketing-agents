# Feature Design and Contracts: Replace initiative title

Back to **Initiative Entry** (currently found at [README.md](README.md)); requirements are owned by **Feature Kickoff** (currently found at [kickoff.md](kickoff.md)).

## Orientation

Replace with a concise architecture overview, existing systems to reuse, changed boundaries, and the sections each implementation area must read. Link the applicable named shared engineering contracts. State proposed versus implemented design.

## Architecture and data flow

Replace with component responsibilities, relevant routes/functions/data, state transitions, user/system sequence, and platform differences. Use a small diagram when it clarifies the interaction.

## Contracts and integration

Replace with existing contract references and any changed API/RPC/event/data shape, owners/callers, invariants, validation, authorization, errors, concurrency/retry/idempotency behavior, and compatibility. Keep one authoritative definition for each shared fact. If no interface changes, name the existing contracts that remain relevant.

## Failure and security

Replace with expected failure modes, recovery, permission/privacy boundaries, abuse-sensitive behavior, and observability. Identify risks and the corresponding requirements or scenarios. Mark inapplicable concerns with reasons.

## Compatibility and rollout

Replace with migrations, supported clients/platforms, feature flags/configuration, deployment order, release checks, monitoring, rollback, and evidence needed to confirm deployment. State “Not applicable” with reasons when no release or data change is involved.

### Delivery groups

Replace with how the work divides into pull requests and why: which items are demanding enough to be reviewed alone, which large changes are mechanical and how their correctness is checked without reading every line, which small items share a pull request, and what has to merge first. The entry's `delivery_groups` metadata holds the one-line reason and the order; put the longer reasoning and any size estimates here. Record each later regrouping under Decisions.

## Decisions

Record each significant decision's date, source, rationale, alternatives, and affected requirements/items/scenarios. Link any shared ADR. Record unresolved choices and their blocked work; do not treat a proposal as a settled contract.
