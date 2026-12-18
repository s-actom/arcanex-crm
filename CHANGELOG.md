# Changelog — Arcanex CRM

All notable changes to Arcanex CRM are documented here.

The format follows Keep a Changelog and the project uses Semantic Versioning.
The public release line starts at `1.0.0`.

## [Unreleased]

### Planned

- Complete English operator/developer documentation.
- Independent multi-arch images for the app, worker, scheduler, voice agent and WaCalls.
- GDPR gap analysis, consent gate, retention configuration and DSAR regression tests.
- International onboarding for currency, locale, time zone, phone country and tax identifiers.
- Signed/pinned distribution and encrypted backup option.

## [1.1.0] — 2026-12-18

### Adicionado

- **Instale o CRM no seu computador, sem domínio e sem conta Supabase** O instalador agora pergunta onde o CRM vai ser usado e instala tudo num só computador com Linux, macOS ou Windows. Ele também fala inglês, e não para mais depois de instalar o Docker nem em servidores com limite baixo de arquivos abertos. Quem já tem o CRM instalado não precisa fazer nada.

### Alterado

- **Identidade principal ARCANEX e inventário de licenças e SBOM nas imagens** A apresentação dos repositórios e a identidade principal dos produtos passam a usar ARCANEX. As imagens distribuídas incluem os avisos disponíveis das dependências Node.js e Go/WaCalls, e o workflow de release anexa um SBOM CycloneDX por imagem e arquitetura, gerado a partir das imagens publicadas. O inventário de release cobre todas as dependências Node.js sem pacotes em falta, e as referências de texto e fonte das licenças não-MIT são verificadas antes da publicação. As instalações existentes, os nomes técnicos e as configurações guardadas não mudam; ninguém precisa de fazer nada.

## [1.0.2] — 2026-12-07

### Added

- Official Arcanex burgundy-and-gold X monogram as the product mark in the
  login, onboarding, sidebar, favicon, generated app icons, documentation and
  GitHub showcase; transparent light/dark variants preserve the supplied
  geometry.
- A real English fresh-install onboarding E2E proof with screenshots covering
  login, welcome, WhatsApp, agent training, pipeline, completion and workspace.
  The test fails if Portuguese copy or the old pipeline labels reappear.

### Changed

- English is the default for every fresh installation: installer, bootstrap
  owner, default organization, database vocabulary, default pipeline and stages,
  default agent name/instructions, funnel fallback packages and agent capability
  labels are localized; Portuguese and Spanish remain supported.
- The Arcanex identity is scoped to the public/login and onboarding surfaces so
  the official burgundy accent is used where a new operator first meets the
  product, while existing semantic colors stay calibrated and accessible.

### Fixed

- Write locale vocabulary to `crm_pipelines` instead of the non-existent
  `organizations.vocabulary` column, which broke organization creation.
- Keep test fixtures at the Portuguese source locale while pinning individual
  users that must exercise the English default.
- Align the LGPD signed-link assertion with the documented 24-hour link lifetime.

## [1.0.1] — 2026-12-06

### ⚠️ Requires attention

- v1.0.1 generates an installation-specific Server Actions encryption key.
  Existing installations receive it on the next `update.sh`; a fresh install
  receives it from `install.sh`.
- The public v1.0.0 image contains Next.js build-time Server Actions and Preview
  Mode keys. No exploitable consumer was found in this app; see
  [docs/security/nextjs-build-keys.md](docs/security/nextjs-build-keys.md).
- Upgrade to v1.0.1. Do not overwrite the immutable v1.0.0 image tags.

### Security

- Generate `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` per installation, preserve it on
  update, and pass it to the app at runtime.
- Add a source regression test and an image gate that fail if the runtime key is
  baked into the image, a build key reaches browser static assets, a dotenv file
  enters the image, or the app starts using bound Server Actions or Preview/Draft
  Mode.
- Publish the evidence-based assessment, residual risk and containment guidance
  for the v1.0.0 images.

### Fixed

- Remove legacy historical release tags from the shell/database isolation
  gates.
- Keep the fresh-onboarding E2E suite in Portuguese and allow English in the
  bootstrap owner script.
- Align the remaining English-default locale tests.

## [1.0.0] — 2026-12-06

### ⚠️ Requires attention

- Node 22 is required for development. The release tooling refuses older runtimes.
- The global WebSocket implementation is required by the realtime client; polyfills are not supported.
- Review the new image namespace, telemetry defaults and self-host paths before updating an existing installation.

### Changed

- Independent Arcanex CRM identity, repository and release line.
- Removed legacy promotional, affiliate, sponsorship, social and community
  material from the public tree; internal evidence, course and process assets
  archived outside the published repository.
- Self-host kit renamed to `selfhost-kit`; operator template renamed to
  `.env.selfhost.example`; start and uninstall scripts renamed to English.
- Telemetry is operator-owned and disabled by default; the legacy community
  Sentry DSN and consent token were removed.
- Installer, release workflow and extension catalog no longer depend on
  legacy-controlled domains or the legacy marketing site.
- Public identity documents rewritten in English: README, ARCHITECTURE,
  VISION, CONTRIBUTING, SECURITY, CODE_OF_CONDUCT, ROADMAP and TRADEMARKS.

### Platform

- Multi-tenancy remains enforced by row-level security through `fn_user_org_ids()` and the application role guards.
- The public REST and MCP contracts are unchanged except for the documented identity and telemetry changes.

### Added

- MIT license, trademark disclaimer and third-party notice.
- Release plan that distinguishes implemented, tested, production-validated and
  planned capabilities.

### Preserved

- MIT license terms.
- Public Git history and release tags.
- CRM, inbox, WhatsApp, automation, AI agent, MCP, RAG, voice, audit and
  self-host capabilities.
- Database baseline installation path and existing API/environment contracts.

### Known limitations

- Unit baseline before transformation was not fully green: 5 tests failed for
  environment/tooling reasons (locale ordering and `tsx --eval` CJS interop).
- Shell suite could not run fully on macOS because `flock` is unavailable.
- Database and end-to-end suites require Docker and were deferred in the
  initial baseline.
- English UI catalog and documentation translation are in progress.
