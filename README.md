# Marketing Agents

A done-for-you, multi-agent marketing system: specialized AI agents (onboarding, prospect discovery, conversation, creative, compliance, analytics, and more) working on shared, deterministic platform services, run by an agency for many client businesses.

- System design and agent roster: [docs/features/product-vision/README.md](docs/features/product-vision/README.md)
- Current plan: [docs/work/marketing-system-foundation/README.md](docs/work/marketing-system-foundation/README.md)
- Contributor and agent guidelines: [AGENTS.md](AGENTS.md)

## Local development

```sh
npm install
cp .env.example .env.local   # the worker loads root .env.local, then .env
# Console: create apps/web/.env.local with DATABASE_URL, BETTER_AUTH_SECRET, BETTER_AUTH_URL, ERASURE_MARKER_KEY (see .env.example)
npm run db:up        # Postgres 17 with PostGIS in Docker
npm run db:migrate
OPERATOR_PASSWORD='12+ characters' npm run operator:create -- --email you@example.com --name "Your Name" --admin
npm run dev          # operator console on http://localhost:3000
npm run dev:worker   # worker with durable workflows
```

Checks: `npm run lint && npm run typecheck && npm run test && npm run docs:check`. Tests need the database running (`npm run db:up`).
