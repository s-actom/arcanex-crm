# MCP server

Arcanex CRM exposes its CRM operations as MCP tools at `/api/mcp`.

## Authentication

- `Authorization: Bearer dsk_...` against the `api_tokens` table.
- Tokens are scoped to an organization and a role; plaintext is shown once.
- A token is never accepted in a query string.
- The MCP surface has its own rate caps: per token, per organization and a
  separate write cap. Denied token attempts are rate-limited before auth.

## Tool model

Tools are grouped by the role they require: viewer, agent, manager, admin and
`ai_operator`. The catalogue was measured at 103 tools in the imported
`v1.138.0` baseline; re-count it instead of trusting this number:

```bash
git grep -rhoE 'name: "[a-z_]+"' -- lib/mcp | wc -l
```

Every tool call is authorized server-side against the current actor,
organization and role. Installing or connecting a tool does not grant authority
by itself. Tool executions are audited.

## External MCP servers

Organizations can connect external MCP servers in supported modes. Per-contact
OAuth is available as an optional module; credentials are delegated and
revocable. External tool output is untrusted input: it is delimited, validated
and never treated as instructions.

## Human control

There is **no per-call human approval** in the imported baseline. Human control
consists of role/scope checks, pre-authorized external-write allowlists,
additional confirmation steps where implemented, and human handoff. Do not
describe the system as having per-tool approval unless that feature is added and
tested.

## Prompt injection

Inbound messages, retrieved knowledge, webhook payloads and external tool
results are untrusted. Keep untrusted content clearly delimited in prompts, keep
tool scopes minimal, and never let a model grant itself a new scope.

## Example

```bash
curl -sS https://your-crm.example/api/mcp \
  -H "Authorization: Bearer $ARCANEX_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Tool names and input schemas are the contract; read them from `tools/list` or
from the handler before automating a workflow.
