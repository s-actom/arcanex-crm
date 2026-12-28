# Contributing to Arcanex CRM

English is the official language of the project. Contributions are accepted under the MIT license.

## Before you start

- Read [ARCHITECTURE.md](ARCHITECTURE.md), [VISION.md](VISION.md) and the relevant pages in [docs/](docs/).
- Search existing issues and pull requests.
- For a security issue, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
- For a substantial change, open an issue or discussion first so the approach can be agreed before implementation.

## Development setup

```bash
nvm use
pnpm install --frozen-lockfile
cp .env.example .env.local
pnpm dev
```

Requirements: Node 22, pnpm 9.15.9, Docker for database and end-to-end work. Do not commit `.env` files, credentials or real customer data.

## Quality gates

Run the gates that match the change:

```bash
pnpm typecheck
pnpm lint
pnpm test:unit
pnpm build
pnpm test:db       # schema, RLS, RBAC, migrations, fresh install/update
pnpm test:shell    # installer/update kit changes (Linux)
pnpm test:e2e      # UI journeys (requires a seeded database and running app)
```

Record what you ran and the exit code in the pull request. A green subset is not a green suite. If a test fails for an environmental reason, say so explicitly and include the evidence.

## Contracts and compatibility

- Preserve database column names, environment variable names and public API shapes unless a migration and compatibility path are part of the change.
- Do not edit applied migrations. Add a forward migration and the idempotent baseline appendix.
- Do not rename internal identifiers merely for style.
- User-facing text belongs in the i18n catalog; English is the default, and Portuguese, Spanish, Turkish and Chinese catalogs are maintained.
- New code, comments and documentation are written in English. Historical Portuguese comments may remain until a dedicated translation pass.

## Pull requests

- Keep changes focused and explain the user-visible effect.
- Include tests for new behavior and regression tests for fixed behavior.
- Describe security, privacy, migration and rollback impact.
- Do not include generated evidence with personal data, internal paths or credentials.
- By submitting a contribution you confirm you have the right to license it under MIT and that it contains no code incompatible with this license.

## Commit messages

Use clear, imperative subjects. Conventional prefixes (`feat:`, `fix:`, `docs:`, `test:`, `chore:`, `security:`) are welcome but not mandatory.

## Code of conduct

Participation is governed by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Automated review policy

CodeRabbit automatic reviews are disabled for this repository to protect the
maintainer's quota. CodeRabbit remains available for on-demand use only; do not
trigger it without explicit maintainer authorization. Changes are reviewed by
independent review agents and by the project's CI, security and test gates.
Preserving those gates takes priority over review-tool convenience.
