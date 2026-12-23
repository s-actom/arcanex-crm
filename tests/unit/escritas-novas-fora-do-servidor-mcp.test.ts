// TL17: the outside MCP server does not register the three new write tools while they are off.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";

import { createMcpServer } from "@/lib/mcp/server";
import { capacidadesLigadas } from "@/lib/organizacao/capacidades";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

const NOVAS = ["crm_link_contact_to_lead", "crm_upload_conversation_media", "crm_create_contact"];

async function listadas(settings: unknown): Promise<string[]> {
  const auth = {
    organizationId: "org-1",
    role: "admin",
    actor: { type: "api_token", id: "tok", role: "admin" },
    apiTokenId: "tok",
    scopes: ["mcp:read", "mcp:write"],
  } as never;
  const server = createMcpServer(auth, "req-1", [], capacidadesLigadas(settings, []));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((t) => t.name);
}

describe("createMcpServer", () => {
  it("leaves the three out by default and keeps the rest", async () => {
    const nomes = await listadas(undefined);
    expect(nomes.filter((n) => NOVAS.includes(n))).toEqual([]);
    expect(nomes).toContain("crm_create_lead");
  });

  it("offers them once the administrator turns them on", async () => {
    expect(await listadas({ atendimento: { escritas_novas: true } })).toEqual(expect.arrayContaining(NOVAS));
  });
});
