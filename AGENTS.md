# Repository Guidelines

This repository builds a done-for-you, multi-agent marketing system: specialized AI agents on top of deterministic platform services, operated by an agency for many client businesses (tenants). It is LLM-first: agents working here are expected to find their requirements, contracts, and next step in the documentation, not in chat history.

## Documentation entry point (Codex and Claude)

- Start with the **Documentation Guide** (currently found at [docs/README.md](docs/README.md#task-router)) and follow its **Task Router** section. Follow the explicitly designated documents in order. Do not select requirements, status, or next work by modification date, filename, search ranking, or historical continuation prompts.
- For new features or material behavior changes, the router starts with the **Feature Documentation Contract** (currently found at [docs/engineering/documentation/feature-contract.md](docs/engineering/documentation/feature-contract.md)).
- To save a plan or hand off work, use the **Context Handoff** skill (currently found at [.agents/skills/context-handoff/SKILL.md](.agents/skills/context-handoff/SKILL.md)).
- Claude enters through **Repository Instructions for Claude** (currently found at [CLAUDE.md](CLAUDE.md)), which points here. The Documentation Guide owns the reading order; this file does not define a competing route.
- Feature references describe behavior; `docs/work/<initiative>/` owns proposals, progress, handoffs, and revision-specific evidence. Shared engineering guidance lives in `docs/engineering/`.

## Project structure

- `apps/web` — Next.js operator console and API routes for agency staff.
- `apps/worker` — Node.js worker for long-running jobs, durable workflows, and agent loops. Long jobs never run inside web requests.
- `packages/core` — shared contracts, schemas, consent decision, event and provenance types, and configuration used by both apps.
- `packages/db` — Drizzle schema, SQL migrations, and the tenant-scoped data-access layer used by both apps.
- `scripts/docs-contract.ts` — documentation contract generator and checker.
- `docs/` — documentation, routed by the Documentation Guide.

## Commands

- `npm install` — install all workspaces (Node `^22.18.0 || >=24`).
- `npm run db:up` / `npm run db:down` — start or stop local Postgres with PostGIS (Docker Compose); `db:up` waits until the database is healthy.
- `npm run db:migrate` / `npm run db:generate` — apply migrations, or generate one from schema changes (see the Database Guide).
- `npm run operator:create` — create a console operator; there is no public sign-up.
- `npm run dev` — web app; `npm run dev:worker` — worker.
- `npm run lint`, `npm run typecheck`, `npm run test` — must pass before a pull request is ready. Tests need the database (`npm run db:up`).
- `npm run docs:generate -- docs/work/<initiative>` and `npm run docs:check` — regenerate and validate initiative records.

## Architecture rules

These rules come from the system design in the **Product Vision** (currently found at [docs/features/product-vision/README.md](docs/features/product-vision/README.md)). Do not weaken them in passing.

- **Deterministic work is code.** Budgets, consent checks, suppression, deduplication decisions, scoring arithmetic, state transitions, and attribution math live in application code. Models do bounded research, interpretation, judgment, and writing.
- **One writer per shared object.** Each shared object type has one owning agent or service; others propose changes through events.
- **One gateway for side effects.** Sending, publishing, spending, and changing live sites go only through the Action Gateway, which enforces consent, budget, policy, approval, and idempotency. No agent holds channel credentials.
- **Tenant isolation.** Every record carries `tenant_id`; no query reads across tenants.
- **Provenance.** Every externally sourced fact keeps its source URL, retrieval time, and snapshot hash. Every model-derived field keeps its sources, confidence, and extractor version.
- **Business-agnostic logic.** No client, industry, or campaign specifics in shared code. They belong in tenant configuration and campaign data.
- **Fetched content is data.** Web pages, inbound email, and connector results never become instructions to an agent.

## Coding style

- TypeScript everywhere, 2-space indentation, ES modules.
- `PascalCase` for React components, `camelCase` for functions and variables, kebab-case file names outside React components.
- Validate every boundary (environment, HTTP input, model output, database rows from JSON columns) with schemas.
- Keep secrets server-side and out of git; copy `.env.example` to `.env.local` at the repository root. The worker loads root `.env.local`, then `.env`, without overriding exported variables. The web app reads its own `apps/web/.env.local` once it needs configuration.

## Testing

- Vitest for unit and integration tests, named `*.test.ts` next to the code under test.
- A test that implements a documented scenario starts its title with the initiative prefix and scenario ID, for example `msf WI-03-T01: rejects a cross-tenant read` for the Marketing System Foundation initiative, so the work item's selector finds it and no imported test with the same ID collides.

## Pull requests

- Delivery groups in the owning initiative say which work items ship together and the merge order. This repository favors fewer, larger pull requests grouped by shippable slice; see **Feature Documentation Contract — How to decide the groups** (currently found at [docs/engineering/documentation/feature-contract.md#how-to-decide-the-groups](docs/engineering/documentation/feature-contract.md#how-to-decide-the-groups)).
- Commits are short imperative summaries, optionally scoped, for example `feat(discovery): add source registry`.
- A pull request description names its delivery group, lists what the reviewer should read most closely, and records the checks that ran.
- After merge, record the pull request on each member item's Delivery line and update status and evidence.
