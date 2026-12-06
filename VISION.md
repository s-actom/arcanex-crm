# Vision — Arcanex CRM

Arcanex CRM is an open-source operating system for sales teams that work through conversation. The CRM, the inbox, the automation engine and the AI agent runtime are one product, self-hosted on infrastructure the operator controls.

## What we believe

1. **Agents should operate, not decorate.** An agent reads real context, retrieves organization knowledge, calls scoped tools, updates the pipeline and hands off to a person when it should. It is auditable and governed like any other operator.
2. **Humans stay in command.** Roles, row-level isolation, approval where it matters and an append-only audit trail are product requirements, not add-ons.
3. **The operator owns the data and the deployment.** No mandatory vendor account, no hidden telemetry and no feature gate that turns a self-hosted installation into a demo.
4. **WhatsApp first, not WhatsApp only.** The messaging and voice layer is modular; the CRM contract stays useful as channels change.
5. **Open source is a maintenance commitment.** Security fixes, migrations, documentation, tests and reproducible distribution are part of the product.

## What we are building

- A CRM that is complete enough to run a sales operation: contacts, companies, pipelines, tasks, appointments, shared inbox, analytics and audit.
- An AI runtime that is honest about its limits: retrieval and tools, not model training; bounded autonomy, not unbounded autonomy.
- A distribution model that a small team can operate: versioned multi-arch images, an installer that does not require editing files on the server, verified backups and a documented rollback.
- An international baseline: English by default, configurable currency, locale, time zone, phone country, address format and tax identifiers; Brazilian capabilities remain available as presets, not hardcoded assumptions.

## What we will not claim

- We will not call prompt updates, memory writes or knowledge refreshes "model training".
- We will not claim GDPR compliance because privacy features exist. We will publish a gap analysis and the technical controls we actually implement.
- We will not publish adoption, revenue or performance numbers we cannot verify.
- We will not remove a capability to make a migration easier.

## Near-term priorities

1. Complete the English UI and operator documentation without breaking existing API, database or environment contracts.
2. Finish the independent image and release pipeline, including the optional WaCalls image.
3. Harden the operational security surface: update integrity, backup encryption, webhook verification and supply-chain checks.
4. Ship the GDPR/internationalization work as measurable controls and documentation.
5. Keep the full test evidence for every release.
