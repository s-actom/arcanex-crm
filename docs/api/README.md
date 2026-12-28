# REST API

Base path: `/api/v1`.

## Authentication

Two mechanisms are supported, and dual authentication is enabled **per route**:

- Session cookie for the browser application.
- `Authorization: Bearer dsk_...` for server-to-server integrations. The
  plaintext token is shown once at creation and stored as a SHA-256 hash.

Never send a token in a query string. A route that accepts bearer tokens also
needs an entry in `lib/auth/public-paths.ts` so the edge proxy does not reject
the request before the handler runs. Count the converted routes with:

```bash
git grep -l "auth-dual" -- app/api/v1
```

Tenant context is resolved from the session, token or a signed webhook secret —
never from the request body.

## Conventions

- JSON keys are `snake_case`.
- Money is an integer `_cents` plus an ISO-4217 `currency`.
- Timestamps are ISO-8601 UTC.
- Identifiers are UUIDs.
- Every response carries `X-Request-Id`.
- Success: `{ "data": ..., "meta"?: { cursor, has_more, total } }`.
- Error: `{ "error": { "code", "message", "details"? } }`.

Use the canonical `ok()` / `fail()` helpers. Do not hand-build responses.

## Validation and authorization

Every external input is validated with Zod. Mutating handlers call the canonical
role guard (`requireRole`, `requirePlatformAdmin`) or a token/HMAC guard before
the side effect, then write an audit entry. Support-read-only sessions must call
`requireSupportWrite`.

## Pagination

Cursor pagination is the default. Treat the cursor as opaque; do not construct or
parse it.

## Idempotency

Creation routes that support `Idempotency-Key` store a receipt in Postgres for
24 hours. The header is not universal; check the route before relying on it.
A concurrent request with the same key is rejected rather than duplicated.

## Rate limits

Rate-limited responses include `X-RateLimit-*` and `Retry-After` on 429. Limits
are applied per route and, for MCP, per token, organization and write class.

## Webhooks

Inbound webhooks are authenticated with HMAC and a path token. Outbound webhook
receivers must verify the signature header with constant-time comparison.
Provider-specific documentation lives in `docs/integracao/` and in the route
handler that implements the contract.

## Compatibility

The database schema, environment variable names and existing response shapes are
treated as contracts. Additive fields are safe; breaking renames require a
migration and a compatibility path.
