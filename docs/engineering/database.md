# Database Guide

Back to **Engineering Documentation Index** (currently found at [README.md](README.md)). Read this before writing migration SQL, changing schema declarations, or changing code that alters transaction scope, writes, locking, conflict handling, or retries.

## Platform

Postgres 17 with PostGIS, run locally through Docker Compose (`npm run db:up`). The same database hosts application data and the durable-workflow system tables. The schema and migration tool is chosen in the **Marketing System Foundation design** (currently found at [docs/work/marketing-system-foundation/design.md#decisions](../work/marketing-system-foundation/design.md#decisions)): Drizzle ORM, with the schema in [packages/db/src/schema.ts](../../packages/db/src/schema.ts) and SQL migrations in [packages/db/migrations/](../../packages/db/migrations/0000_initial_schema.sql).

- `npm run db:generate` writes a migration from schema changes; review the SQL before committing it, and add `SET LOCAL lock_timeout` and `statement_timeout` at its top.
- `npm run db:migrate` applies pending migrations to `DBOS_SYSTEM_DATABASE_URL`, or `DATABASE_URL` when that is unset (use Neon's direct URL, not the pooled one).
- Each test run creates its own `marketing_agents_test_<pid>_<random>` database on the server named by `TEST_DATABASE_URL` (default: the local Docker database), migrates it from scratch, and drops it at the end, so parallel runs do not interfere.

## Rules

1. **Tenant isolation.** Every tenant-owned table has a non-null `tenant_id`, and every unique constraint and index that identifies a business record includes it. Queries filter by tenant in the data-access layer, never only in the UI.
2. **Append-only ledgers.** The consent and suppression ledgers, the event log, cost entries, and field provenance are insert-only, enforced by database triggers. Corrections are new rows that supersede earlier ones. No `UPDATE` or `DELETE` paths exist in application code for them. The one exception is erasing a person on request: the database function `erase_person` may delete that person's provenance rows and blank the evidence or payload of ledger rows about them, and the trigger accepts exactly those changes from that function and nothing else. The exception is specified in the **Marketing System Foundation design** (currently found at [docs/work/marketing-system-foundation/design.md#account-maps-activity-and-propensity-scores](../work/marketing-system-foundation/design.md#account-maps-activity-and-propensity-scores)). Add no second exception without a recorded decision. Contract versions are immutable in the same way, except for their one approval.
3. **Migrations are forward-only.** A committed migration is never edited. Fix forward with a new migration. Every migration is reviewed as SQL, including generated SQL.
4. **Safe defaults.** Set a short `lock_timeout` (2s) and `statement_timeout` (30s) in migrations unless a reviewed exception is recorded in the work item. Create large indexes concurrently, outside a transaction.
5. **Idempotent writes.** External side effects and job steps carry idempotency keys with a unique constraint, so a retry cannot create a second row. A database constraint cannot stop a second external effect: a provider can accept a send or a charge before the process records success. So the gateway also passes the idempotency key to the provider where the provider supports one. Where it does not, an ambiguous result (timeout, crash after the call) marks the action `unknown`, and the gateway reconciles it against the provider's records before any retry; it never retries an `unknown` action blindly.
6. **Provenance columns.** Facts from outside sources store the source URL, retrieval time, and snapshot hash next to the value or in a linked evidence table.

## Evidence for a database change

Record, per migration file: what it changes, its lock and rewrite behavior, its rollback or fix-forward path, and where it ran (local, integrated, deployed), keeping those results apart in the work item's evidence.
