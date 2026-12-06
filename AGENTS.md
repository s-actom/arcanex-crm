# AGENTS.md — Arcanex CRM

Portable instructions for coding agents. `CLAUDE.md` is the canonical engineering contract; this file mirrors it for other tools.

## Project

Arcanex CRM is an independent open-source AI sales OS: Next.js 16 + Supabase Postgres, multi-tenant with RLS, WhatsApp channels, automation and an MCP-exposed AI agent runtime. English is the official language.

Stack majors: Next.js 16, React 19, TypeScript 6, Tailwind 4, Zod 4, Vitest 4, Playwright 1, Sentry 11, ESLint 10.

## Read before coding

- `CLAUDE.md` — non-negotiable contracts
- `ARCHITECTURE.md` — runtime shape
- `docs/threat-model.md` — attack surface
- `docs/doctrine/` — detailed engineering doctrine

## Commands

```bash
pnpm install --frozen-lockfile
pnpm dev
pnpm typecheck
pnpm lint
pnpm test:unit
pnpm build
pnpm test:db
pnpm test:shell
pnpm test:e2e
```

## Rules

- Tenant tables: `organization_id` + RLS. Service role bypasses RLS, so filter the organization explicitly from a trusted source — never from the body.
- Use `getUser()`, never `getSession()`, on the server.
- Zod-validate every external input. Use `ok()`/`fail()`; keep `X-Request-Id`.
- Every mutation writes an audit entry; mutating routes use the canonical authorization guard.
- Schema change = forward migration + idempotent baseline appendix. Never edit an applied migration. Test fresh install and upgrade-with-data.
- API tokens are hashed; never put secrets in query strings or logs.
- `event_log` is the queue; triggers never make HTTP calls.
- AI tools are scope-checked server-side. Retrieved content is untrusted. No model training or live A/B split exists here.
- New user-facing text goes through i18n; English is default and existing locales stay.
- New code, comments and docs are in English. Do not rename internal identifiers, database fields, environment variables or API contracts just for style.
- No default telemetry. No secrets, personal paths or customer data in the repository.
- Production compose services reference published images; CI builds multi-arch images; installation uses versions.
- Do not claim a full pass from a subset of tests. Record exact commands and exit codes. Mark unverified claims as unverified.

## Embedded guides

`arcanex-cliente-novo`, `arcanex-contribuir`, `arcanex-curso`, `arcanex-doutrina`, `arcanex-extensao`, `arcanex-instalar`, `arcanex-metricas`, `arcanex-operacao`, `arcanex-prompt`, `sistema-vivo`.

## Key paths

| Path | Purpose |
|---|---|
| `app/api/v1/` | REST handlers |
| `app/api/mcp/` | MCP server |
| `app/app/`, `app/admin/` | tenant UI, platform UI |
| `lib/agent-engine/`, `lib/ai/` | agent runtime, retrieval, models |
| `lib/auth/` | session, roles, public paths |
| `workers/` | event consumers, scheduler targets |
| `supabase/baseline.sql` | supported fresh-install schema |
| `selfhost-kit/` | install, update, backup, diagnostics |
| `tests/` | unit, invariants, shell, e2e |

## Package and brand rules

- User-facing brand comes from installation/organization settings, never from a hardcoded product name.
- The default brand constant lives in one place (`lib/branding.ts`).
- Do not reintroduce upstream promotional links, affiliate links, sponsorship banners or maintainer telemetry.

## Verification

Report what you ran, the exit code and any deferred suite. A clean scan is not proof of security; an unexecuted test is not a pass.
