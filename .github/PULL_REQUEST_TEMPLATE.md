# What this pull request does

<!-- 1–3 sentences from the point of view of someone using the product. If it closes an issue: Closes #123 -->

---

## Change destination

- [ ] Core product
- [ ] Extension / module
- [ ] Both (describe the core consumer and the extension path)
- [ ] Infrastructure, documentation or tests

Why:

## Checklist

- [ ] `pnpm typecheck` passes
- [ ] `pnpm lint` passes
- [ ] Relevant tests exist and pass (`pnpm test:unit`, and `pnpm test:db` / `pnpm test:e2e` where applicable)
- [ ] RLS and tenant isolation tested if a tenant-aware table, query or policy changed
- [ ] Audit entry emitted for mutations
- [ ] External input validated with Zod
- [ ] No secrets, personal data, internal paths or customer media added
- [ ] Schema change includes a forward migration, the idempotent baseline appendix and `-- manifest:`
- [ ] Documentation updated in English when a contract changed
- [ ] Migration/rollback impact described

## Evidence

Commands run, exit codes, and screenshots or logs for user-visible changes. Do not
claim a full pass from a subset of the gates.

## Review policy

Changes are reviewed by independent review agents and the repository's CI,
security and test gates. CodeRabbit automatic reviews are disabled; do not
trigger CodeRabbit without maintainer authorization.
