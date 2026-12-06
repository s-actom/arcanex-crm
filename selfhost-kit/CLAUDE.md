# Self-host kit — agent note

This directory is the supported installation and recovery kit for Arcanex CRM.
Read the repository-level [`../CLAUDE.md`](../CLAUDE.md) and
[`../AGENTS.md`](../AGENTS.md) before changing it.

Rules:

- No production compose service may build on the operator's machine.
- Every image must be a published, versioned multi-arch image.
- Changes to `install.sh`, `update.sh`, `backup.sh`, `restore.sh` or the compose
  overlays require shell tests and an upgrade/rollback test.
- Do not add a hosting-provider affiliate link, promotional banner or default
  telemetry to the installer.
- Installation must not require editing files on the server by hand.


## Installation facts that must stay true

- The full embedded guide is `.agents/skills/arcanex-instalar/SKILL.md`.
- Supabase: use the **Session pooler** connection string; the Direct connection is IPv6-only and fails from an IPv4 VPS.
- DNS: the domain needs a **registro A** pointing to the server before TLS can be issued.
- `SUPABASE_ACCESS_TOKEN` is the optional path that configures the auth e-mail links automatically.
- Supported AI providers include OpenRouter, Anthropic and OpenAI; the AI key can be configured later.
- Sentry is opt-in: use `SENTRY_DSN=off` to keep telemetry disabled, and replace every `*_PULL_POLICY` reference with a versioned image tag for production.
- A verificação em duas etapas é opcional; the installer must not force it.
