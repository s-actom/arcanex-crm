# GDPR gap analysis — Arcanex CRM

Status: **analysis, not a compliance claim**. This document records the technical
controls that exist, the controls that are partial, and the organizational work
that remains. Arcanex CRM does not claim GDPR compliance because privacy
features exist.

Date: 2026-12-06
Scope: the application and the self-hosted deployment model. The operator of an
instance is the controller of the personal data processed in that instance; the
project maintainers are not a processor of operator data.

## Technical controls present

| Area | What exists | Evidence / limitation |
|---|---|---|
| Tenant isolation | RLS on tenant-aware tables; cross-tenant invariant suite; application role guards | Representative tests, not proof of exhaustive coverage. Service-role paths need manual organization filters. |
| Access control | Supabase Auth, server-side `getUser()`, four tenant roles, platform admin, optional MFA, support-read-only mode | MFA is optional by default. |
| Audit | Append-only `api_audit_log`; actor, organization, token and action codes; CSV export | Retention default is long; operator policy still required. |
| Consent | `contacts.consent` JSONB by purpose (`marketing`, `transactional`, `profiling`) with timestamp/source/version; opt-out detection | Consent is not a universal send gate on every outbound path. |
| Access / portability | LGPD request workflow; export collector; PDF/JSON; signed download | Link lifetime reduced from 72h to 24h; no automated DSAR E2E in this repository yet. |
| Erasure | Anonymization cascade over contact, conversations, messages, activities, media and related records | Irreversible by design; tenant deletion is broader and requires confirmation. |
| Retention | Configurable retention floors for queues, audit, capture, case chat and calendar mirror; scheduled crons | Some floors are TypeScript-only, not database-enforced. |
| Telemetry | Disabled by default; operator-owned Sentry only; upstream DSN removed | Self-hosted Sentry is the operator's responsibility. |
| Data residency | Supabase project region or same-VPS database is a deployment choice | No per-tenant residency field or automatic routing. |
| Encryption | TLS in transit; encrypted column ciphertext for sensitive fields where implemented | Backups are local gzip and unencrypted by default. Host compromise remains a risk. |

## Gaps that remain

1. **Consent as a universal gate.** The consent record and opt-out exist, but
   every marketing/automation/campaign path must be reviewed and gated before a
   send. This is a technical change with regression tests, not a documentation
   task.
2. **Records of processing (ROPA), DPIA and DPA templates.** The project does
   not ship an operator-ready ROPA, DPIA template, data processing agreement or
   subprocessor register. These are organizational artifacts; templates can be
   added, but the operator must complete and sign them.
3. **EU representative / DPO.** Not applicable to every deployment; the operator
   must decide and document it. The app stores a DPO contact for the operator.
4. **Breach notification.** No incident-response workflow with 72-hour
   notification support. Logs and audit exist; the process is missing.
5. **Right to restriction / objection.** The request model centers on access,
   export and erasure. Restriction/objection is not a first-class workflow.
6. **Consent UI.** The data model exists; a complete consent-capture and
   consent-history surface is not verified end to end.
7. **International transfers.** Subprocessor locations and transfer safeguards
   must be documented per deployment. The project does not provide a legal
   transfer mechanism.
8. **Backup protection.** Optional encryption and offsite/immutable storage are
   not implemented by default.
9. **Data minimization in evidence and logs.** The public repository excludes
   internal evidence, but operators must configure log and media retention for
   their own environment.
10. **Cookie/consent banner.** The application uses essential authentication
    cookies. If an operator adds analytics or marketing cookies, a consent
    mechanism is required; it is not provided.

## Recommended sequence

1. Add an explicit marketing-consent gate to every outbound path and test it.
2. Add restriction/objection request types and a consent-history surface.
3. Publish ROPA, DPIA, DPA and subprocessor templates with clear "complete this"
   instructions.
4. Add an encrypted-backup option and document offsite/immutable storage.
5. Add an automated DSAR test against a seeded database.
6. Add a breach-response runbook with evidence collection and notification
   checklists.
7. Expose retention policy in the operator settings and enforce it in the
   database where possible.

## What this document does not establish

- It does not establish a lawful basis for any processing.
- It does not establish that an operator's deployment is compliant.
- It does not replace legal review.
- It does not claim that technical controls alone satisfy GDPR.
