---
id: WI-02
title: Workspace builds, lints, and tests in CI
status: done-awaiting-confirmation
tier: mvp
owner: claude
delivery_group: PG-01
requirements: &id001
- REQ-016
depends_on: []
required_reading:
- ../kickoff.md#req-016-the-repository-is-llm-first
- ../design.md#architecture-and-data-flow
- ../design.md#decisions
tests:
- id: WI-02-T01
  requirements: *id001
  kind: unit
  path: ../../../../packages/core/src/config.test.ts
  selector:
    runner: vitest
    name: msf WI-02-T01
- id: WI-02-T02
  requirements: *id001
  kind: unit
  path: ../../../../packages/core/src/config.test.ts
  selector:
    runner: vitest
    name: msf WI-02-T02
- id: WI-02-T03
  requirements: *id001
  kind: static
- id: WI-02-T04
  requirements:
  - REQ-016
  kind: unit
  path: ../../../../packages/core/src/env-files.test.ts
  selector:
    runner: vitest
    name: msf WI-02-T04
- id: WI-02-T05
  requirements:
  - REQ-016
  kind: unit
  path: ../../../../packages/core/src/env-files.test.ts
  selector:
    runner: vitest
    name: msf WI-02-T05
evidence:
  - scenarios: [WI-02-T01, WI-02-T02]
    revision: "fcce111c4873cc6463bad6af09bfe307f133d0bb"
    date: "2026-12-20"
    environment: "Local container, Node 22.23.5, npm 10.9.9, no database"
    result: pass
    source: "npx vitest run -t 'msf WI-0'"
    limitations: "Local run; CI has not run yet."
  - scenarios: [WI-02-T03]
    revision: "fcce111c4873cc6463bad6af09bfe307f133d0bb"
    date: "2026-12-20"
    environment: "Local container, Node 22.23.5, npm 10.9.9, no database"
    result: pass
    source: "npm run lint && npm run typecheck"
    limitations: "Local run; next build also succeeded locally. CI has not run yet."
  - scenarios: [WI-02-T01, WI-02-T02, WI-02-T03, WI-02-T04, WI-02-T05]
    revision: "25e8e5352481c193c6b736b0280332eaeffa2e2e"
    date: "2026-12-20"
    environment: "GitHub Actions ubuntu-latest, Node 22, push to main after PR 1 merged; no database"
    result: pass
    source: "https://github.com/videofactsai/marketing-agents/actions/runs/50673155968/job/156361601174"
    limitations: "CI job 'Lint, typecheck, tests, documentation contract' on the merge commit. The worker's live database check did not run in CI."
---

# WI-02: Workspace builds, lints, and tests in CI

## Current state

- **Blockers:** None.
- **Next action:** None; merged in PR 1. Awaiting the owner's confirmation.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Implemented by Claude; reviewed by the owner.

## What

Supports REQ-016 with an npm workspace: Next.js operator console shell with a health route, a worker that checks Postgres and PostGIS, a core package with validated runtime configuration, Docker Compose for Postgres 17 with PostGIS, and shared lint, typecheck, and test configuration. No product behavior.

## When

Same group as WI-01. Complete when lint, typecheck, and tests pass locally and in CI.

## Where

Existing: [packages/core/src/config.ts](../../../../packages/core/src/config.ts), [apps/worker/src/index.ts](../../../../apps/worker/src/index.ts), [apps/web/app/layout.tsx](../../../../apps/web/app/layout.tsx), [docker-compose.yml](../../../../docker-compose.yml).

## How

Configuration is parsed once at start-up with zod and never echoes values. The worker defers DBOS to WI-04.

## Testing

### WI-02-T01: Valid configuration loads

- **Preconditions/input:** `DATABASE_URL` set to a Postgres URL, `ANTHROPIC_API_KEY` empty.
- **Action:** Call `loadRuntimeConfig`.
- **Expected result:** Returns the URL and treats the empty key as unset.
- **Implementation/location:** Vitest in packages/core. Selector name: `msf WI-02-T01`.

### WI-02-T02: Invalid configuration is refused without leaking secrets

- **Preconditions/input:** Missing URL, then a MySQL URL containing a password.
- **Action:** Call `loadRuntimeConfig`.
- **Expected result:** Throws `ConfigError` naming the field; the message does not contain the password.
- **Implementation/location:** Vitest in packages/core. Selector name: `msf WI-02-T02`.

### WI-02-T03: Lint and typecheck pass

- **Preconditions/input:** The workspace at the PG-01 head.
- **Action:** Run `npm run lint` and `npm run typecheck`.
- **Expected result:** Both exit 0.
- **Implementation/location:** Static check in CI.

### WI-02-T04: Worker loads root environment files without overriding exports

- **Preconditions/input:** A root `.env.local` and `.env` defining the same variable, and one variable already exported.
- **Action:** Call `loadRootEnvFiles`.
- **Expected result:** `.env.local` wins over `.env`; the exported value is kept.
- **Implementation/location:** Vitest in packages/core. Selector name: `msf WI-02-T04`.

### WI-02-T05: Missing environment files are not an error

- **Preconditions/input:** A root with no environment files.
- **Action:** Call `loadRootEnvFiles`.
- **Expected result:** Returns an empty list and changes nothing.
- **Implementation/location:** Vitest in packages/core. Selector name: `msf WI-02-T05`.

## Delivery

- **Implementation:** Merged. Delivery group: PG-01.
- **Pull request:** [PR 1](https://github.com/videofactsai/marketing-agents/pull/1), merged 2026-12-20 as `25e8e53`.
- **Acceptance verification:** CI passed on the merge commit; see `evidence`.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** None beyond the open decisions in the kickoff.
