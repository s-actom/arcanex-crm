<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/arcanex-monogram-gold-512.png">
  <img src="docs/brand/arcanex-monogram-burgundy-512.png" alt="ARCANEX" width="72" height="41">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/arcanex-crm-hero-dark.svg">
  <img src="docs/assets/brand/arcanex-crm-hero-light.svg" alt="ARCANEX CRM. Open-source sales CRM with a shared WhatsApp inbox, AI agents and sales pipelines." width="100%">
</picture>

<h1>ARCANEX CRM</h1>

**Maintained and developed by ARCANEX.**

**Run customer conversations and sales workflows with AI agents on your own infrastructure.**

ARCANEX CRM brings your WhatsApp inbox, sales pipelines and automation into a
self-hosted workspace. Give agents access to your knowledge and scoped CRM
tools, then route sensitive or unresolved conversations to your team.

[![MIT license](https://img.shields.io/badge/license-MIT-6a2336)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/s-actom/arcanexcrm?color=76562c)](https://github.com/s-actom/arcanexcrm/releases/latest)
[Self-host with Docker](selfhost-kit/README.md)

[Product tour](#product-tour) · [Architecture](#architecture) · [Quick start](#quick-start) · [Documentation](#documentation)

</div>

## Product tour

### Work from a shared WhatsApp inbox

See the conversation, take ownership, add context and hand it off without
losing the thread. The inbox supports WAHA and the official Meta Cloud API.

[![ARCANEX CRM inbox with a wholesale inquiry and a conversation assigned to the sales team](docs/assets/showcase/inbox.webp)](docs/assets/showcase/inbox.webp)

### Keep the next sales action visible

Track opportunities across stages, see who owns the next step and connect the
deal to its contact and conversation history.

[![ARCANEX CRM sales pipeline with synthetic wholesale opportunities organized by stage](docs/assets/showcase/pipeline.webp)](docs/assets/showcase/pipeline.webp)

[Explore the full gallery](docs/showcase.md) for the dashboard, agent settings,
knowledge library, workflow builder, analytics and mobile inbox.

## Core capabilities

- **AI agents.** Configure instructions and model providers. Scoped tools let
  agents carry out operations such as updating leads and creating follow-ups.
- **Knowledge retrieval.** Index FAQs, policies and other supported sources so
  agents can retrieve relevant business context before replying.
- **Workflow automation.** Start rules from events, evaluate conditions and run
  actions for tasks such as routing inquiries or handing them to an operator.
- **MCP and REST.** Connect external agents and integrations to the CRM through
  the MCP interface or the versioned API.
- **Human oversight.** Assign conversations, set guardrails and inspect agent
  runs. Handoff keeps the conversation available to your team.
- **Self-hosting.** Run the app and workers with Docker. Each organization has
  its own workspace, and you control the installation and database.

## Product walkthrough

Follow a wholesale inquiry through the shared inbox, into the sales pipeline and
on to a human follow-up.

[Read the product walkthrough](docs/showcase.md#walkthrough)

## Architecture

[![Architecture diagram showing channels, the tenant workspace, scoped tools, the durable event queue, workers and Supabase](docs/assets/showcase/architecture.svg)](docs/assets/showcase/architecture.svg)

The app serves the workspace and API. Inbound events enter a durable Postgres
queue. Workers process agent and workflow runs, retrieving knowledge and calling
model providers or scoped tools when configured. Operators handle escalations in
the shared inbox. Membership, role checks and row-level security scope tenant
access. [Read the architecture reference](ARCHITECTURE.md).

**Stack** · Next.js App Router, React, TypeScript, Tailwind CSS, Supabase
(PostgreSQL, Auth, Realtime and Storage), pgvector and Docker.

## Quick start

Use Ubuntu 22.04 or 24.04 with at least 4 GB of RAM (8 GB recommended). The
installer offers to install Docker and then asks where you will use the CRM: on
this computer, on a server with your domain, or with an existing Supabase
project. If `git` is missing, run `sudo apt-get install -y git` first.

```bash
git clone https://github.com/s-actom/arcanexcrm.git arcanex-crm
cd arcanex-crm
bash selfhost-kit/install.sh
```

A new installation runs the latest published release with all its images (an older
one while they are still missing): the installer moves a clean clone of the main
branch to its `vX.Y.Z` tag, so code, database baseline and images match.

[Read the self-host guide](selfhost-kit/README.md) for prerequisites, versioned
images, updates, backups and recovery.

## On your own computer

ARCANEX CRM also runs on a personal computer, without a domain or a server. It needs no Supabase account: the database is installed with it. It opens at `http://crm.localhost:3090` and only that computer can reach it.

**macOS 13 or later**, Apple Silicon or Intel, 8 GB of memory. Open Terminal and run:

```bash
curl -fsSL https://raw.githubusercontent.com/s-actom/arcanexcrm/main/selfhost-kit/mac.sh | bash
```

**Windows 11, or Windows 10 version 2004 or later**, 8 GB of memory. Open PowerShell and run:

```powershell
irm https://raw.githubusercontent.com/s-actom/arcanexcrm/main/selfhost-kit/windows.ps1 -OutFile "$env:TEMP\arcanex-crm.ps1"
powershell -ExecutionPolicy Bypass -File "$env:TEMP\arcanex-crm.ps1"
```

**Linux desktop** (Ubuntu or Debian): use the commands above and choose "On this computer".

The macOS installer creates a small Linux virtual machine with [Lima](https://lima-vm.io). The Windows installer uses WSL2 and asks for administrator rights and a restart only when WSL2 is off. Both run the same Linux installer, start ARCANEX CRM when you sign in and put a shortcut on the Desktop. Run the same command again to resume after an interruption. ARCANEX Voice and ARCANEX CRM can run on the same computer, and each one is removed on its own.

To remove ARCANEX CRM and all its data, on Linux (from the `arcanex-crm` directory), macOS and Windows, in this order:

```bash
bash selfhost-kit/uninstall.sh
```

```bash
curl -fsSL https://raw.githubusercontent.com/s-actom/arcanexcrm/main/selfhost-kit/mac.sh | bash -s -- --uninstall
```

```powershell
irm https://raw.githubusercontent.com/s-actom/arcanexcrm/main/selfhost-kit/windows.ps1 -OutFile "$env:TEMP\arcanex-crm.ps1"
powershell -ExecutionPolicy Bypass -File "$env:TEMP\arcanex-crm.ps1" -Uninstall
```

| System | Status on December 10, 2026 |
| --- | --- |
| Ubuntu 22.04 and 24.04, amd64 and arm64, including Ubuntu Desktop | Installed and used on clean machines, beside ARCANEX Voice. Removed and reinstalled on Ubuntu Desktop |
| macOS 27 on Apple Silicon | Installed, used and removed on a real Mac, beside ARCANEX Voice |
| Windows Server 2025 (amd64, WSL2) | Installed, used, restarted and removed on real Windows, beside ARCANEX Voice |
| Windows 11 | The first step, turning on WSL2, was verified. The rest uses the same steps as Windows Server 2025 and is not yet verified |
| Windows 10 and macOS on Intel | Not yet verified |

## Documentation

- [Documentation index](docs/index.md) and [developer setup](docs/developer/README.md)
- [Operations](docs/operations/README.md) and [runbooks](docs/runbooks/)
- [REST API](docs/api/README.md) and [MCP tools](docs/mcp/README.md)
- [Release notes](https://github.com/s-actom/arcanexcrm/releases) and [roadmap](ROADMAP.md)
- [Software bills of materials](docs/sbom.md)
- [Maintenance and upstream policy](MAINTENANCE.md)

## Notices channel

The application includes a channel for notices from the maintainers to whoever
administers an installation. It ships without a public key, so it is off: it
shows nothing and makes no network request. The key list is in
[`lib/recados/chaves.ts`](lib/recados/chaves.ts). Setting
`RECADOS_CHAVE_PUBLICA` turns the channel on with your own key, and
`RECADOS_GERAL=desligado` turns it off.

When the channel is on, the server downloads one signed file from a fixed
address on GitHub, or from `RECADOS_ORIGEM` if you set it. The host of that file
sees your server's address and the time of the request. The request carries no
name, conversation, customer or version of your system.

## Status and limits

Version 1.4.0 defaults to English. English, Brazilian Portuguese, Spanish and
Dutch (Nederlands) have full interface coverage. European Portuguese and French
cover the main screens and fall back to Brazilian Portuguese where needed.

Belgium and the Netherlands share one Dutch option (`nl`). Changing the
interface language leaves the company's country, currency and time zone
unchanged. See [language and regional settings](docs/operations/internationalization.md)
and the [release notes](CHANGELOG.md).

The agent runtime uses prompts, retrieval and tools. Model training and live
traffic splitting are outside its scope. Human oversight uses handoff and
guardrails. Per-tool human approval is unavailable. The optional voice profiles
have partial production evidence, and official Meta WhatsApp calling is
unavailable. The [GDPR gap analysis](docs/security/gdpr-gap-analysis.md) tracks
the remaining work.

## Contributing and license

Read [Contributing](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md)
and the [security reporting policy](SECURITY.md). English is the project's
contribution language.

[MIT licensed](LICENSE). ARCANEX CRM is an independent open-source project
maintained and developed by ARCANEX. Its public history starts at its first release. The MIT copyright notice is in
[LICENSE](LICENSE); notices and third-party terms are in [NOTICE](NOTICE) and
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). [Trademarks](TRADEMARKS.md)
records third-party rights.

ARCANEX CRM has no affiliation or endorsement from Meta, WhatsApp, WAHA,
Supabase or other providers named in the documentation. Their product names
and logos belong to their owners.
