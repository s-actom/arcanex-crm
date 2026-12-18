# Roadmap — ARCANEX CRM

This roadmap distinguishes shipped work from planned work. No item is marked complete without an execution record.

## Now — v2.0 independent baseline

- [x] Preserve the public Git history and release tags.
- [x] ARCANEX CRM identity, neutral installer kit and removal of promotional infrastructure.
- [x] Operator-owned telemetry; no project DSN.
- [x] Independent image namespace and release workflow foundations.
- [ ] English default UI with complete English catalog.
- [ ] English canonical operator/developer/API/MCP documentation.
- [ ] Independent multi-arch images for app, worker, scheduler, voice agent and WaCalls.
- [ ] Security hardening: signed/pinned images, encrypted backup option, webhook signature defaults, dependency and secret gates.
- [ ] GDPR gap analysis and technical controls (consent gate, retention configuration, DSAR tests, documentation).
- [ ] International onboarding: currency, locale, time zone, phone country, address format, tax identifier type.
- [ ] Fresh-install, update-with-data, backup/restore and cross-tenant validation evidence.

## Next — operational maturity

- [ ] Automated release evidence bundle (tests, image digests, checksums) beyond the SBOM and third-party licence inventory prepared in the release workflow.
- [ ] Upgrade-path test from the current baseline to v2.x.
- [ ] Accessibility audit on the primary journeys.
- [ ] Metadata/phone normalization for additional countries without breaking Brazilian formats.
- [ ] Documentation translation workflow for pt-BR and Spanish.

## Later — platform extensions

- [ ] Public extension catalog with an operator-configurable origin.
- [ ] Additional commerce and calendar adapters.
- [ ] Shared event contracts with Arcanex Voice as an independent, MCP-based integration.
- [ ] Agent evaluation harness for retrieval quality and tool-selection regressions.

## Explicitly not planned

- Model training or fine-tuning inside this product.
- A mandatory hosted control plane or telemetry service.
- Removing self-hosted capabilities to simplify distribution.
- Publishing adoption or performance claims that cannot be measured.
