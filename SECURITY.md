# Security Policy — Arcanex CRM

## Supported versions

Arcanex CRM is distributed as rolling releases. Security fixes target the latest release only. Self-hosted operators are responsible for keeping their installation current and for the security of the host, network and database.

| Version | Supported |
|---|---|
| Latest release | Yes |
| Older snapshots | No |

## Reporting a vulnerability

Do **not** open a public issue for a vulnerability.

Use GitHub's private vulnerability reporting on this repository: **Security → Advisories → Report a vulnerability**. Include reproduction steps, affected version/commit, impact and any relevant logs with secrets removed.

You can expect an acknowledgement within 7 days and an assessment within 30 days. Confirmed issues receive a fix and, when appropriate, a published advisory with credit.

## In scope

- Cross-tenant access, RLS bypass or missing organization filters
- Authentication, session, RBAC or MFA bypass
- Exposure of personal data, media or credentials
- Webhook signature bypass or replay
- Injection through API, webhook, file upload or agent/tool content boundaries
- MCP authorization flaws, excessive tool privilege or prompt-injection paths with security impact
- Supply-chain or update-path weaknesses in the published images and installer
- Telemetry or backup exposure

## Out of scope

- Vulnerabilities in third-party services (Supabase, WAHA, Meta, AI providers) — report them upstream, though we welcome a note if our configuration makes them worse.
- Misconfiguration of an operator's host, firewall, DNS or TLS.
- Social engineering and physical access.
- Denial of service from unbounded resource consumption without a concrete security boundary being crossed.

## Baseline hardening

- Telemetry is disabled by default and is never sent to project maintainers.
- API tokens are stored as hashes; plaintext is shown once.
- Webhook signatures use constant-time comparison; missing secrets fail closed where the integration supports it.
- Tenant isolation is enforced in the database and re-checked in the application.
- Audit records are append-only for non-owner roles.
- Container images are built by CI for AMD64 and ARM64 and are intended to be referenced by version.

The project does not claim that a clean scanner result makes an installation secure. Operators must review their own deployment, network exposure, backups and data-retention obligations.
