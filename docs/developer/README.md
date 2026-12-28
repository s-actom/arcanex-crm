# Developer guide

## Setup

```bash
nvm use
pnpm install --frozen-lockfile
cp .env.example .env.local
pnpm dev
```

Requirements: Node 22, pnpm 9.15.9, Docker for database and end-to-end work.
Never commit `.env` files, credentials or customer data.

## Database

The supported fresh-install artifact is `supabase/baseline.sql`, not the
historical migration chain. Apply the baseline, then use forward migrations plus
the idempotent baseline appendix for new schema changes. Never edit an applied
migration. Test fresh install, re-apply and upgrade-with-data:

```bash
pnpm test:db
pnpm test:db:update
```

## Quality gates

```bash
pnpm typecheck
pnpm lint
pnpm test:unit
pnpm build
pnpm test:shell   # Linux: installer/update kit
pnpm test:e2e     # seeded database and Playwright
```

Record the exact commands and exit codes. A subset is not a full pass. If a
suite cannot run in the current environment, say so and mark it unverified.

## Contracts

- Multi-tenancy: `organization_id` on tenant tables, RLS, explicit filters on
  service-role queries.
- Auth: `getUser()` server-side; never `getSession()`.
- API: Zod validation, canonical guards, `ok()`/`fail()`, audit on mutations.
- AI: retrieved content is untrusted; tools are scope-checked server-side.
- Packaging: no production compose service builds on the operator's machine;
  images are multi-arch and versioned.
- i18n: English is the default; all user-facing strings go through the catalog.

## Reading order

1. [CLAUDE.md](../../CLAUDE.md) — engineering contract
2. [ARCHITECTURE.md](../../ARCHITECTURE.md)
3. [docs/threat-model.md](../threat-model.md)
4. [docs/doctrine/](../doctrine/) — detailed doctrine (translation in progress)
5. [CONTRIBUTING.md](../../CONTRIBUTING.md)
