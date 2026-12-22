---
id: WI-05
title: Operators sign in and manage tenants in the console
status: in-progress
tier: mvp
owner: claude
delivery_group: PG-02
requirements: &id001
- REQ-006
depends_on:
- WI-03
required_reading:
- ../kickoff.md#req-006-operators-manage-tenants-in-a-console
- ../design.md#architecture-and-data-flow
tests:
- id: WI-05-T01
  requirements: *id001
  kind: integration
  path: ../../../../apps/web/lib/console-auth.test.ts
  selector:
    runner: vitest
    name: msf WI-05-T01
- id: WI-05-T02
  requirements: *id001
  kind: manual
evidence:
  - scenarios: [WI-05-T01]
    revision: "4eac549cc25299738e040ea9ac94b60bb748cda7"
    date: "2026-12-20"
    environment: "Local container, Node 22.23.5, Docker postgis/postgis:17-3.5"
    result: pass
    source: "npx vitest run -t 'msf WI-0[345]'"
    limitations: "Local run against the route handlers and proxy function, with Better Auth 1.7.31; CI passed on the first PR 2 push; this rerun follows the review fixes."
  - scenarios: [WI-05-T02]
    revision: "4eac549cc25299738e040ea9ac94b60bb748cda7"
    date: "2026-12-20"
    environment: "Local container, next build and next start, Chromium headless, Docker postgis/postgis:17-3.5"
    result: not-run
    source: "Playwright-driven walkthrough of next start: sign in, create tenant, create business profile and offer, create an audience spec with validation errors shown under fields, fix, save, approve, export"
    limitations: "Driven by a script in a headless browser rather than a person; the owner has not walked through it yet. Not deployed."
---

# WI-05: Operators sign in and manage tenants in the console

## Current state

- **Blockers:** None.
- **Next action:** The owner chose Better Auth on 2026-12-20 (see design.md). Get the PG-02 pull request through CI and review, then have the owner walk through WI-05-T02.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Agency operators and admins. Implemented by Claude; reviewed by the owner.

## What

Delivers REQ-006: authentication for operators, tenant list and creation, contract editors with validation, run and cost views.

## When

After WI-03, in the same pull request.

## Where

Pages and server actions in [apps/web/app/(console)/](../../../../apps/web/app/(console)/page.tsx), sign-in in [apps/web/app/sign-in/](../../../../apps/web/app/sign-in/page.tsx), auth set-up and session checks in [apps/web/lib/](../../../../apps/web/lib/session.ts), the proxy in [apps/web/proxy.ts](../../../../apps/web/proxy.ts), and operator creation in [apps/web/scripts/create-operator.ts](../../../../apps/web/scripts/create-operator.ts).

## How

Better Auth with its Drizzle adapter keeps operators and sessions in our Postgres (`auth_*` tables); public sign-up is disabled and an admin creates operators from the command line. The sign-in form posts to Better Auth's endpoint, whose rate limit (5 attempts a minute per address) is stored in Postgres so every Vercel instance shares it. The proxy makes a fast cookie check (redirect for pages, 401 for API routes); every page, server action, and route handler then validates the session on the server. Contract editors are generated from the zod schemas, with errors shown under each field. Admins can engage the tenant kill switch, recorded as an event; while it is on, every billable call for the tenant is refused at reservation (sends will also check it once the PG-04 gateway exists). All data access goes through the tenant-scoped layer.

## Testing

### WI-05-T01: Unauthenticated requests are refused

- **Preconditions/input:** No session.
- **Action:** Request a tenant page and API route.
- **Expected result:** Redirect to sign-in and 401 respectively; no data returned.
- **Implementation/location:** Vitest on route handlers. Selector name: `msf WI-05-T01`.

### WI-05-T02: Operator completes tenant setup without database access

- **Preconditions/input:** A signed-in operator.
- **Action:** Create a tenant, fill and approve an AudienceSpec.
- **Expected result:** Saved and approved with visible validation errors along the way.
- **Implementation/location:** Manual walkthrough.

## Delivery

- **Implementation:** Implemented in the PG-02 pull request. Delivery group: PG-02.
- **Pull request:** https://github.com/videofactsai/marketing-agents/pull/2
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** No MFA yet (Better Auth's two-factor plugin is the planned path). Runs and costs are views only; starting runs arrives with PG-03 and PG-04. Not deployed to Vercel yet. Deferred from the PR 2 adversarial review (Dec 22 2026; findings in https://claude.ai/artifact/APm4jiGiWNhG3dzGttxJEt): sign-in throttling is keyed only on `X-Forwarded-For`, with no per-account limit, which holds on Vercel (it overwrites the header) but not behind other proxies (M5). Server actions trust their bound arguments without shape checks, leaving out `expectedVersion` skips the stale-edit check, and a failed approval is swallowed (L5). Any operator can read and edit every tenant and approve a contract they wrote, which matches the single-agency design but is not yet recorded as a decision (L9).
