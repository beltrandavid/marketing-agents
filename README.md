# Marketing Agents

A done-for-you, multi-agent marketing system: specialized AI agents (onboarding, prospect discovery, conversation, creative, compliance, analytics, and more) working on shared, deterministic platform services, run by an agency for many client businesses.

- System design and agent roster: [docs/features/product-vision/README.md](docs/features/product-vision/README.md)
- Current plan: [docs/work/marketing-system-foundation/README.md](docs/work/marketing-system-foundation/README.md)
- Contributor and agent guidelines: [AGENTS.md](AGENTS.md)

## Local development

```sh
npm install
cp .env.example .env.local   # the worker loads root .env.local, then .env
npm run db:up
npm run dev          # operator console on http://localhost:3000
npm run dev:worker   # worker
```

Checks: `npm run lint && npm run typecheck && npm run test && npm run docs:check`.
