# Changelog — Arcanex CRM

All notable changes to the independent Arcanex CRM line are documented here.
The imported upstream history is preserved only in the offline recovery archive; the public repository has an independent history.

The format follows Keep a Changelog and the project uses Semantic Versioning.
The independent line starts at `1.0.0`; the upstream baseline is `1.138.0`
(commit `0e2c123e`).

## [Unreleased]

### Planned

- Complete English operator/developer documentation.
- Independent multi-arch images for the app, worker, scheduler, voice agent and WaCalls.
- GDPR gap analysis, consent gate, retention configuration and DSAR regression tests.
- International onboarding for currency, locale, time zone, phone country and tax identifiers.
- Signed/pinned distribution and encrypted backup option.

## [1.0.0] — 2026-12-06

### ⚠️ Requires attention

- Node 22 is required for development. The release tooling refuses older runtimes.
- The global WebSocket implementation is required by the realtime client; polyfills are not supported.
- Review the new image namespace, telemetry defaults and self-host paths before updating an existing installation.

### Changed

- Independent Arcanex CRM identity, repository and release line, derived from
  DeskcommCRM `v1.138.0` (MIT). Full history and original authorship preserved.
- Removed upstream promotional, affiliate, sponsorship, social and community
  material from the public tree; internal evidence, course and process assets
  archived outside the published repository.
- Self-host kit renamed to `selfhost-kit`; operator template renamed to
  `.env.selfhost.example`; start and uninstall scripts renamed to English.
- Telemetry is operator-owned and disabled by default; the upstream community
  Sentry DSN and consent token were removed.
- Installer, release workflow and extension catalog no longer depend on
  upstream-controlled domains or the upstream marketing site.
- Public identity documents rewritten in English: README, ARCHITECTURE,
  VISION, CONTRIBUTING, SECURITY, CODE_OF_CONDUCT, ROADMAP, NOTICE,
  UPSTREAM and TRADEMARKS.

### Platform

- Multi-tenancy remains enforced by row-level security through `fn_user_org_ids()` and the application role guards.
- The public REST and MCP contracts are unchanged except for the documented identity and telemetry changes.

### Added

- MIT/upstream provenance record, trademark disclaimer and third-party notice.
- Release plan that distinguishes implemented, tested, production-validated and
  planned capabilities.

### Preserved

- MIT license and original copyright notice.
- Full Git history, tags and historical authorship.
- CRM, inbox, WhatsApp, automation, AI agent, MCP, RAG, voice, audit and
  self-host capabilities from the imported baseline.
- Database baseline installation path and existing API/environment contracts.

### Known limitations

- Unit baseline before transformation was not fully green: 5 tests failed for
  environment/tooling reasons (locale ordering and `tsx --eval` CJS interop).
- Shell suite could not run fully on macOS because `flock` is unavailable.
- Database and end-to-end suites require Docker and were deferred in the
  initial baseline.
- English UI catalog and documentation translation are in progress.
