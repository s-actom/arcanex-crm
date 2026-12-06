# Architecture — Arcanex CRM

This document describes the running system, not the full historical design record in `docs/`. Measured counts reflect the imported `v1.138.0` baseline and must be re-measured after structural changes.

## Layers

| Layer | Implementation |
|---|---|
| **Application** | Next.js 16 App Router. UI and route handlers in one repository. Server Components by default; client islands where state or browser APIs are required. Edge middleware is `proxy.ts`. |
| **Data** | Supabase Postgres. Tenant-aware tables carry `organization_id` and row-level security through helper functions such as `fn_user_org_ids()`. Supabase Auth, Realtime and Storage are used directly. |
| **Events** | Lightweight event sourcing: `event_log` rows are written by triggers and consumed by workers. A database trigger never performs HTTP. |
| **Scheduling** | 55 cron endpoints are driven by the scheduler container; a host cron watchdog is available in the self-host kit. |
| **AI** | A single model-call seam routes to supported providers, with per-organization credentials and budgets, RAG over pgvector, scoped MCP tools, guardrails and human handoff. |
| **Channels** | WAHA and the official Meta Cloud API are first-class WhatsApp transports; email, webchat, social and other adapters are optional modules. |
| **Distribution** | Four multi-arch images (app, worker, scheduler, voice agent) published by CI to GHCR and pulled by the self-host kit. Optional images (WaCalls, Asterisk) are referenced by pinned third-party versions. |

## Request and agent flow

```text
request
  -> proxy.ts (request ID, session validation, public-path decisions)
  -> route handler
       1. Zod validates external input
       2. authorization guard (role, platform admin, token, HMAC)
       3. organization resolved from a trusted source, never the body
       4. query through RLS or an explicit organization filter
       5. audit on mutation
       6. ok()/fail() response
```

```text
inbound WhatsApp
  -> HMAC verification + idempotency
  -> event_log
  -> agent worker
  -> knowledge retrieval + scoped tools
  -> guardrails before send
  -> channel adapter
  -> human handoff when a trigger fires
```

## AI runtime

- Durable queue plus `workers/agent-worker`; the legacy dispatcher is retired.
- One model seam with provider routing, purpose bindings, a reserve model and per-organization credentials.
- A before-send chain with content, policy and handoff checks.
- MCP server with role- and scope-checked tools, token authentication, rate limits and durable audit.
- RAG with pgvector, configurable embedding providers, citations and an optional "always retrieve before answering" mode per agent.
- Memory tiers: history window, compaction, contact notes, checkpoints and organization memory.
- Human-approved improvement proposals; no model training, no fine-tuning and no live A/B traffic split.

## Database initialization

The supported fresh-install artifact is `supabase/baseline.sql`. The historical migration chain does **not** rebuild the schema from zero; early migrations are stubs and later migrations assume baseline objects. This was verified against the upstream baseline and is intentionally unchanged. New schema changes must be additive migrations **and** an idempotent baseline appendix.

## Multi-tenancy

`organization_id` is mandatory on tenant-aware tables. RLS is enabled across the tenant schema; a catalog sweep protects tables created by modules. Service-role access bypasses RLS, so every service-role query must filter the organization explicitly. The invariant suite includes cross-tenant probes, but representative tests are not a proof of exhaustive coverage.

## Distribution and updates

- Images are published for `linux/amd64` and `linux/arm64`.
- Installs pull versioned images; the application, worker and scheduler share a version.
- Updates back up the database before applying the baseline and verify isolation policies afterwards; automatic rollback restores the previous image on health failure. The database update is not atomic — this limitation is documented and tracked.
- No service in the production compose file builds on the operator's machine.

## Observability

Sentry is optional and operator-owned. There is no default DSN. Structured application logs carry request IDs; audit records are append-only and retained according to the configured policy.

## Where to look next

- [README.md](README.md)
- [docs/](docs/) — operator, developer, API and MCP documentation
- [docs/threat-model.md](docs/threat-model.md)
- [docs/runbooks/](docs/runbooks/)
- [UPSTREAM.md](UPSTREAM.md) — provenance and the imported baseline
