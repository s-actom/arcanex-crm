# Arcanex CRM ↔ Arcanex Voice integration recommendations

Status: recommendations only. No cross-project code, deployment or runtime
dependency is introduced by this document. Arcanex Voice is maintained
independently.

## Principles

1. Integrate through documented APIs and MCP contracts, never by sharing a
   database or a deployment.
2. Each project keeps its own tenants, credentials, audit trail and release
   cadence.
3. A failed integration must degrade to the standalone product, not break the
   CRM or the voice platform.

## Shared identity

- Use the organization's CRM `organization_id` as the tenant correlation key in
  integration metadata, never as a substitute for authenticating the caller.
- Use E.164 phone numbers plus a country code as the external customer key.
  Resolve to a CRM contact through the CRM API or MCP, not through a direct
  database query.
- Exchange only the identifiers needed for the call; do not send full contact
  records or message bodies unless the CRM call explicitly requests them.

## CRM context during a call

Recommended sequence for a voice platform:

1. Receive or place the call and identify the remote number.
2. Call a CRM MCP read tool (or a dedicated REST endpoint) to resolve the
   contact and active lead.
3. Fetch a small context pack: display name, owner, pipeline/stage, open tasks,
   recent activity summary, consent/opt-out status.
4. Include the context in the voice agent's prompt as untrusted data.
5. After the call, write a summary/note and, when appropriate, create a task or
   appointment through an idempotent CRM API call.

The voice platform should not infer CRM state from raw message history unless a
specific tool exposes it with the caller's role and organization scope.

## Knowledge and memory

- Keep each project's knowledge base independent by default.
- For shared knowledge, expose a retrieval API/MCP tool with explicit source
  scopes and tenant checks; do not copy embeddings or documents across
  databases.
- Treat voice-call memory and CRM memory as separate stores with an explicit
  retention policy. A shared summary is data written into the CRM, subject to
  the CRM's retention and deletion rules.

## Events and handoff

Suggested versioned event contracts (names are proposals, not existing
guarantees):

- `voice.call.started`, `voice.call.answered`, `voice.call.ended`
- `voice.call.transcript_ready`, `voice.call.summary_ready`
- `crm.contact.updated`, `crm.appointment.created`, `crm.task.created`
- `handoff.requested`, `handoff.accepted`, `handoff.completed`

Each event should carry `organization_id`, a stable event id, an idempotency key,
the source system, a schema version and a timestamp. Delivery should be
at-least-once with consumer-side idempotency. Do not put message contents,
transcripts or personal data in headers or URLs.

Human handoff: the voice platform should be able to request a CRM handoff with a
reason and summary; the CRM remains the source of truth for who owns the
conversation and for the audit trail.

## Appointments and follow-ups

- The CRM owns availability, appointments and reminders.
- The voice platform requests availability and creates/reschedules appointments
  through CRM tools; it does not write the calendar tables directly.
- Follow-ups created by voice should be CRM tasks or automation triggers, with
  the same consent/opt-out checks as any other outbound path.

## Analytics and cost

- Reconcile calls to CRM activity by organization and contact.
- Keep model/voice cost records in each platform; if a unified view is needed,
  expose aggregated cost dimensions rather than raw provider keys.
- Organization-level budgets should remain enforceable independently. A shared
  budget can be a later, explicit feature with its own failure semantics.

## Security requirements

- OAuth client credentials or scoped API tokens, never a shared service-role key.
- Per-tenant authorization and audit on every cross-project call.
- Rate limits and timeouts; the CRM must remain available if the voice platform
  is down.
- Prompt-injection boundaries: transcripts, summaries and external tool output
  are untrusted input.
- No default telemetry shared between the projects.

## Suggested first integration slice

The smallest useful and reversible slice is:

1. Read-only CRM lookup by phone through one scoped MCP tool.
2. A post-call note/task creation call with idempotency.
3. A human-handoff event with an explicit reason.

This adds value without merging the platforms or introducing a shared database.
