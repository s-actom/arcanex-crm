![Arcanex CRM](docs/brand/og-social-preview.png)

# Arcanex CRM

**The open-source AI sales OS for teams that sell on WhatsApp.**

Arcanex CRM combines a multi-tenant CRM, a shared inbox, WhatsApp messaging,
workflow automation and an agent runtime that can read knowledge, call tools,
move deals and hand work to people — on infrastructure you control.

[![License: MIT](https://img.shields.io/badge/license-MIT-0f766e)](LICENSE)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-0b0d0f)](https://nextjs.org)
[![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6)](https://www.typescriptlang.org)
[![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20Auth-3ecf8e)](https://supabase.com)
[![Self-hosted](https://img.shields.io/badge/self--hosted-Docker-14b8a6)](selfhost-kit)

Arcanex CRM is an independent project. It is not a GitHub fork, its public
history starts with an independent commit, and it does not depend on the
original maintainers' infrastructure. See [UPSTREAM.md](UPSTREAM.md) for
provenance and [NOTICE](NOTICE) for attribution.

## Demo

The screens below are from the real English-default self-hosted onboarding E2E flow, with
synthetic data. All product surfaces use the supplied burgundy-and-gold Arcanex X monogram. The animated tour is [docs/assets/demo.gif](docs/assets/demo.gif).

| | |
|---|---|
| ![English login](docs/assets/screenshots/login.png) | ![Onboarding](docs/assets/screenshots/onboarding-welcome.png) |
| English default login | Guided first-run onboarding in English |
| ![Agent training](docs/assets/screenshots/agent-training.png) | ![Pipeline](docs/assets/screenshots/pipeline-builder.png) |
| Train the agent, provider and guardrails | A ready-made English board |
| ![Complete](docs/assets/screenshots/onboarding-complete.png) | ![Inbox](docs/assets/screenshots/app-dashboard.png) |
| Complete onboarding checklist | The workspace after onboarding |

## What it does

| Area | Capabilities |
|---|---|
| **CRM** | Contacts, companies, multi-pipeline Kanban, stages, lead scoring and routing, tasks, appointments, timelines, tags and custom fields |
| **Shared inbox** | Real-time conversations, assignment and transfer, notes, archive, human handoff briefings |
| **WhatsApp** | WAHA sessions (HMAC-signed webhooks, pacing, groups) and the official Meta Cloud API (templates, media, delivery status) |
| **AI agents** | Per-organization agents, multi-provider model routing, RAG over organization knowledge, tool calling, memory, versioning, previews and run traces |
| **MCP** | The CRM exposed as role-scoped MCP tools for internal and external agents, with token auth, rate limits and audit |
| **Automation** | WHEN/IF/THEN rules, webhooks in and out, follow-ups, campaigns, cadences and appointment reminders |
| **Voice (optional)** | SIP/Asterisk voice-agent profile and a WhatsApp voice-call profile; both opt-in and documented with their limits |
| **Operations** | Multi-tenant RLS, four human roles, platform administration, append-only audit, cost budgets, media pipeline, backup/restore |
| **Privacy** | LGPD request workflow (export, redaction, retention), audit trails; GDPR gap analysis and controls are in progress — this project does **not** claim GDPR compliance |

The AI runtime is a prompt, retrieval and tool system. It does **not** train or
fine-tune models.

## Architecture

![Arcanex CRM architecture](docs/architecture/overview.svg)

- **Application**: Next.js 16 App Router, React 19, TypeScript strict, Tailwind 4.
  UI, route handlers and Server Actions share one repository; `proxy.ts` is the
  edge entry point.
- **Data**: Supabase Postgres with row-level security, Auth, Realtime and Storage.
  Retrieval uses pgvector; the append-only `event_log` feeds workers and schedulers.
- **Runtime**: separate worker, scheduler and optional voice agent; AI calls go
  through one provider seam with per-organization credentials, budgets and
  guardrails.
- **Distribution**: multi-arch images published by GitHub Actions; the self-host
  kit pulls versioned images instead of building on the operator's VPS.

Details: [ARCHITECTURE.md](ARCHITECTURE.md), [docs/](docs/),
[docs/threat-model.md](docs/threat-model.md).

## Quick start (self-hosted)

Requirements: a Linux VPS with Docker and Compose, 4 GB RAM minimum (8 GB
recommended), a domain, and a Supabase project or the same-VPS Supabase option.

```bash
git clone https://github.com/s-actom/arcanex-crm.git
cd arcanex-crm
bash selfhost-kit/install.sh
```

The installer provisions the environment, starts the stack and verifies health.
Non-interactive installations can use
[`.env.selfhost.example`](.env.selfhost.example). Read the scripts in
[`selfhost-kit/`](selfhost-kit) before running them.

Update, back up and restore:

```bash
bash selfhost-kit/update.sh
bash selfhost-kit/backup.sh
bash selfhost-kit/restore.sh <backup>
```

The updater keeps the previous images for rollback; the database update is not
atomic, so take and verify a backup first. See [docs/runbooks](docs/runbooks).

## Status and limits

`v1.0.2` is the current release of the independent Arcanex line, based on
DeskcommCRM `v1.138.0` (`0e2c123e`). English is the default UI language;
Portuguese and Spanish are available; Turkish and Chinese stay in construction.
The v1.0.0 and v1.0.1 releases remain available and immutable.

Known limitations are tracked openly: no Meta WhatsApp calling API integration,
no per-tool human approval, partial production evidence for the voice profiles,
and no claim of GDPR compliance. Installations are responsible for their own
backups, TLS termination and data-controller obligations. See
[docs/reports](docs/reports) for the evidence attached to each release.

## Development

```bash
nvm use                 # Node 22
pnpm install            # pnpm 9.15.9
cp .env.example .env.local
pnpm dev                # http://localhost:3000
pnpm worker             # durable agent worker (separate process)
```

Database: apply [`supabase/baseline.sql`](supabase/baseline.sql), **not** the
migration chain. The baseline is the supported fresh-install artifact;
historical migrations are a maintainer record. This is a verified property of
the upstream schema.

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

`pnpm gov:verify` is the fast contributor gate. It does not replace `test:db`
or `test:e2e` for schema, RLS or UI changes.

## Security and privacy

- Never commit credentials. API tokens are stored as hashes; webhook signatures
  are verified with constant-time comparison.
- Installations are tenant-isolated with RLS and application role guards.
  Cross-tenant tests are part of the database invariant suite.
- Sentry/telemetry is **opt-in and operator-owned**; there is no maintainer DSN
  and no default telemetry.
- The Next.js build-key assessment and the v1.0.1 installation-specific runtime
  key are documented in
  [docs/security/nextjs-build-keys.md](docs/security/nextjs-build-keys.md).
- v1.0.2 is the English-default, official-identity release; the fresh-install
  English onboarding proof is in [docs/reports](docs/reports).
- Report vulnerabilities privately through GitHub Security Advisories. Do not
  open a public issue. See [SECURITY.md](SECURITY.md).
- Self-hosted operators are the controllers of the personal data processed in
  their instance.

## Contributing

English is the official project language. Read [CONTRIBUTING.md](CONTRIBUTING.md),
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) and [AGENTS.md](AGENTS.md). Contributions
are accepted under the MIT license; do not include code you cannot license.

## License and attribution

MIT. The original copyright notice is preserved in [LICENSE](LICENSE). Upstream
provenance, third-party notices and trademark disclaimers are in
[UPSTREAM.md](UPSTREAM.md), [NOTICE](NOTICE) and [TRADEMARKS.md](TRADEMARKS.md).

Arcanex CRM is an independent project. It is not affiliated with or endorsed by
the original DeskcommCRM maintainers, HostGator, Meta, WhatsApp, WAHA, Supabase
or the other providers named in the documentation. Product names and logos are
trademarks of their respective owners.
