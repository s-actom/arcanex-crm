# Arcanex CRM

**An open-source AI sales OS for teams that sell on WhatsApp.**

Arcanex CRM combines a multi-tenant CRM, a shared inbox, WhatsApp messaging, workflow automation and an agent runtime that can read knowledge, call tools, move deals and hand work to people — on infrastructure you control.

This is an independent open-source project. It is not a GitHub fork, its public Git history starts with an independent initial commit, and it does not depend on the original maintainers' infrastructure. See [UPSTREAM.md](UPSTREAM.md) for provenance and [NOTICE](NOTICE) for attribution.

[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-black)](https://nextjs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)](https://www.typescriptlang.org)
[![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20Auth-3ecf8e)](https://supabase.com)
[![Self-hosted](https://img.shields.io/badge/self--hosted-Docker-orange)](selfhost-kit)

## What it does

| Area | Capabilities |
|---|---|
| **CRM** | Contacts, companies, multi-pipeline Kanban, stages, lead scoring and routing, tasks, appointments, timelines, tags, custom fields |
| **Shared inbox** | Real-time conversations, assignment and transfer, notes, archive, human handoff briefings |
| **WhatsApp** | WAHA sessions (HMAC-signed webhooks, anti-ban pacing, groups) and the official Meta Cloud API (templates, media, delivery status) |
| **AI agents** | Per-organization agents, multi-provider model routing, RAG over organization knowledge, tool calling, memory, versioning, previews and run traces |
| **MCP** | The CRM exposed as role-scoped MCP tools for internal and external agents, with token auth, rate limits and audit |
| **Automation** | WHEN/IF/THEN rules, webhooks in and out, follow-ups, campaigns, cadences and appointment reminders |
| **Voice (optional)** | SIP/Asterisk voice-agent profile and a WhatsApp voice-call profile; both are opt-in and documented with their limits |
| **Operations** | Multi-tenant RLS, four human roles, platform administration, append-only audit, cost budgets, media pipeline, backup/restore |
| **Privacy** | LGPD request workflow (export, redaction, retention), audit trails; GDPR gap analysis and controls are in progress — this project does **not** claim GDPR compliance |

The AI runtime is a prompt, retrieval and tool system. It does **not** train or fine-tune models.

## Status

`v1.0.1` is the current security patch of the independent Arcanex line, based on DeskcommCRM `v1.138.0` (`0e2c123e`). The v1.0.0 release remains available and immutable. The product surface is preserved; the identity, distribution, telemetry and documentation are being migrated to Arcanex. The authoritative test evidence is in [the final report](docs/reports) as it is produced — no capability is marked as validated without an execution record.

Known limitations are tracked openly, including: no Meta WhatsApp calling API integration, no per-tool human approval, partial production evidence for the voice profiles, and English UI coverage still being completed.

## Quick start (self-hosted)

Requirements: a Linux VPS with Docker and Docker Compose, 4 GB RAM minimum (8 GB recommended), a domain, and a Supabase project or the same-VPS Supabase option.

```bash
git clone https://github.com/s-actom/arcanex-crm.git
cd arcanex-crm
bash selfhost-kit/install.sh
```

The installer provisions the environment, starts the stack and verifies health. Prefer to inspect first? Read the scripts in [`selfhost-kit/`](selfhost-kit) before running them. Non-interactive installations can use [`.env.selfhost.example`](.env.selfhost.example).

After installation, open `https://<your-domain>` and complete onboarding. Update with:

```bash
bash selfhost-kit/update.sh
```

Back up and restore with `selfhost-kit/backup.sh` and `selfhost-kit/restore.sh`; review [docs/runbooks](docs/runbooks) before production use.

## Development

```bash
nvm use                 # Node 22
pnpm install            # pnpm 9.15.9
cp .env.example .env.local
pnpm dev                # http://localhost:3000
pnpm worker             # durable agent worker (separate process)
```

Database: apply [`supabase/baseline.sql`](supabase/baseline.sql), **not** the migration chain. The baseline is the supported fresh-install artifact; historical migrations are a maintainer record. This is a verified property of the upstream schema and is not changed by this project.

Quality gates:

```bash
pnpm typecheck
pnpm lint
pnpm test:unit
pnpm build
pnpm test:db            # Docker + Postgres: RLS and invariants
pnpm test:shell         # self-host kit (Linux; requires flock)
pnpm test:e2e           # Playwright + seeded database
```

`pnpm gov:verify` is the fast contributor gate (typecheck, lint, channel/role lint, unit tests). It does not replace `test:db` or `test:e2e` for schema, RLS or UI changes.

## Architecture

- **Application**: Next.js 16 App Router, React 19, TypeScript strict, Tailwind 4. UI and route handlers live in one repository; edge middleware is `proxy.ts`.
- **Data**: Supabase Postgres with row-level security on tenant-aware tables, Supabase Auth, Realtime and Storage. AI retrieval uses pgvector.
- **Events**: a lightweight `event_log` table feeds workers and schedulers. Database triggers never make HTTP calls.
- **AI**: one model-call seam with provider routing, per-organization credentials and budgets, retrieval, tool execution, guardrails and human handoff.
- **Distribution**: multi-arch container images published by CI; the self-host kit pulls versioned images rather than building on the operator's server.

Details: [ARCHITECTURE.md](ARCHITECTURE.md), [docs/](docs/), [docs/threat-model.md](docs/threat-model.md).

## Security and privacy

- Never commit credentials. API tokens are stored as hashes; webhook signatures are verified with constant-time comparison.
- Installations are tenant-isolated with RLS and application-level role guards. Cross-tenant tests are part of the database invariant suite.
- Sentry/telemetry is **opt-in and operator-owned**; there is no maintainer DSN and no default telemetry.
- Report vulnerabilities privately through GitHub Security Advisories on this repository. Do not open a public issue. See [SECURITY.md](SECURITY.md).
- Self-hosted operators are the controllers of the personal data processed in their instance.

## Contributing

English is the official project language. Read [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) and [AGENTS.md](AGENTS.md). Contributions are accepted under the MIT license; do not include code you cannot license.

## License and attribution

MIT. The original copyright notice is preserved in [LICENSE](LICENSE). Upstream provenance, third-party notices and trademark disclaimers are in [UPSTREAM.md](UPSTREAM.md), [NOTICE](NOTICE) and [TRADEMARKS.md](TRADEMARKS.md).

Arcanex CRM is an independent project. It is not affiliated with or endorsed by the original DeskcommCRM maintainers, self-hosted VPS, Meta, WhatsApp, WAHA, Supabase or the other providers named in the documentation. Product names and logos are trademarks of their respective owners.
