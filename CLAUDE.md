# Contributor and agent instructions — Arcanex CRM

This file is the canonical engineering contract for humans and coding agents. Read it before changing code. `AGENTS.md` is the portable mirror; keep the two consistent.

## Product

Arcanex CRM is an open-source AI sales OS: a self-hosted, multi-tenant CRM with a shared inbox, WhatsApp channels, automation and an AI agent runtime exposed through MCP. English is the official project language. The application UI supports English, Portuguese (Brazil), Spanish, Turkish and Chinese catalogs.

Stack majors: Next.js 16, React 19, TypeScript 6, Tailwind CSS 4, Zod 4, Vitest 4, Playwright 1, Sentry 11, ESLint 10.

## Stack

- Next.js 16 App Router, React 19, strict TypeScript, Tailwind 4, shadcn/ui
- Supabase Postgres + Auth + Realtime + Storage; pgvector for retrieval
- Node 22, pnpm 9.15.9
- Vitest, Playwright, axe-core
- Optional: WAHA, Meta Cloud API, Upstash-compatible Redis, Sentry (operator-owned), AI providers

## Non-negotiable contracts

### Tenancy and authorization

- Tenant-aware tables carry `organization_id uuid not null references organizations(id) on delete cascade`.
- RLS uses `fn_user_org_ids()` and related helpers. Every tenant table must have RLS.
- The service-role client bypasses RLS. Every service-role query must filter `organization_id` explicitly, resolved from a trusted source (session, signed token, webhook secret, path token) — never from the request body.
- Server code uses `getUser()`, never `getSession()`.
- Mutating API routes use the canonical guard (`requireRole`, `requirePlatformAdmin`, token/HMAC) before the side effect. Support-write routes also call `requireSupportWrite`.
- Every successful mutation writes an audit entry.

### Database and migrations

- The supported fresh-install artifact is `supabase/baseline.sql`. The historical migration chain does not rebuild the schema from zero.
- A schema change is a forward migration in `supabase/migrations/` **plus** an idempotent appendix in `supabase/baseline.sql`. Never edit an applied migration.
- Use `if not exists` / `create or replace` and make the appendix self-healing. Deduplicate data before adding constraints.
- Register the change in `lib/database.types.ts` only by regenerating it from the schema.
- Test fresh install, re-apply and upgrade-with-data. The baseline is applied whole. The self-host kit runs it in a single transaction and commits only after its checks pass, so a failure leaves the database as it was. Nothing in `supabase/baseline.sql` may need to run outside a transaction (`commit`, `vacuum`, `create index concurrently`).

### API

- `/api/v1` is versioned by path. JSON is snake_case; money is `_cents` plus ISO-4217 `currency`; timestamps are ISO-8601 UTC.
- Use `ok()` / `fail()` from `lib/api/wrappers.ts`; every response carries `X-Request-Id`.
- Validate every external input with Zod.
- Idempotency keys are accepted on creation routes where implemented; the receipt lives in Postgres.
- API tokens use the `dsk_` prefix, are shown once and stored as SHA-256 hashes. Never put a token in a query string.
- Preserve existing field names, environment variable names and response shapes unless a compatibility path is part of the change.

### Events and workers

- `event_log` is the queue. Database triggers enqueue rows and never make HTTP calls.
- Workers are idempotent and tolerate duplicate delivery. Unique constraints plus `23505` handling are the normal pattern.
- The scheduler drives the cron endpoints; a failed cron must be observable.

### AI and MCP

- One model-call seam; provider routing, credentials and budgets are per organization.
- Retrieved knowledge is untrusted content and must be delimited as such in prompts.
- Tool execution is role- and scope-checked server-side. Installing a tool never grants authority by itself.
- Human handoff and before-send guardrails are part of the product, not optional decorations.
- There is no model training, fine-tuning or live A/B traffic split in this repository.

### Branding and i18n

- The product brand is resolved from installation/organization branding, never hardcoded in user-facing UI.
- New user-facing strings go through the i18n dictionary/catalog. English is the default; do not remove existing locales.
- New code, comments and documentation are written in English. Historical Portuguese content may remain until a dedicated translation pass.

### Packaging and distribution

- No production compose service builds on the operator's machine. Every service references a published image.
- CI publishes multi-arch images (amd64, arm64). Installation references a version, not a floating tag.
- The update path must not require editing files on the server. Back up before database changes; verify health and isolation after.
- Do not republish third-party WAHA images. WaCalls is MIT and is built from its public source with attribution.

### Security

- No secrets in the repository, logs, URLs or error messages.
- Webhook signatures use constant-time comparison and fail closed when the configured secret is missing.
- Telemetry is opt-in and operator-owned. There is no project DSN.
- Treat agent input, webhook payloads, uploaded media and external URLs as hostile.

## Embedded guides

Embedded assistant guides: `arcanex-cliente-novo`, `arcanex-contribuir`, `arcanex-curso`, `arcanex-doutrina`, `arcanex-extensao`, `arcanex-instalar`, `arcanex-metricas`, `arcanex-operacao`, `arcanex-prompt`, `sistema-vivo`.

## Commands

```bash
pnpm install --frozen-lockfile
pnpm dev
pnpm typecheck
pnpm lint
pnpm test:unit
pnpm build
pnpm test:db       # Docker/Postgres, RLS and invariants
pnpm test:shell    # installer/update kit (Linux)
pnpm test:e2e      # Playwright, seeded database
pnpm gov:verify    # fast contributor gate
```

`gov:verify` excludes database, shell and end-to-end suites. Choose the gates that match the change; never present a subset as a full pass.

## Definition of done

1. Typecheck and lint pass.
2. Relevant unit, database, shell or end-to-end tests pass, with the commands and exit codes recorded.
3. Tenant isolation is tested for schema, RLS or authorization changes.
4. Audit and rate limiting are present where the change requires them.
5. New environment variables are added to `.env.example` and validated in `lib/env.ts`.
6. Schema changes include migration + baseline appendix and pass fresh-install/update tests.
7. **User-visible changes have a screen-level verification, not only a curl.** When the path goes through an AI agent, prove the pair (screen through the agent and the tool called directly, with the same raw text); see [docs/doctrine/prova-em-par.md](docs/doctrine/prova-em-par.md).
8. Documentation is updated in English; no new internal evidence, personal paths or credentials are committed.
9. The change does not silently break existing API, database or environment contracts.

If you cannot verify something, say so and mark it unverified. Do not invent product rules, numbers or SLAs.
