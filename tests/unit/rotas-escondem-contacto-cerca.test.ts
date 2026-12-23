/**
 * Fence: with "Hide other sellers' contacts" on, a route that reaches a contact's table with the service
 * key has to ask the session first (lib/contacts/session-sees.ts), be for managers and up, or be listed
 * below with a written reason. The table list comes from the generated schema types.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { hangingTables, unprovenEntries } from "./helpers/cerca-de-contactos";

const EXCEPTIONS: Record<string, string> = {
  "app/api/v1/cadencias/[id]/inscricoes/[inscricaoId]/route.ts DELETE":
    "asks negocioVisivel (the session) about the enrollment's deal before changing it",
  "app/api/v1/cold-call/resultado/route.ts POST": "reads the deal and the contact with the session first; 404 otherwise",
  "app/api/v1/contacts/[id]/avatar/route.ts GET": "reads the contact with the session first; 404 otherwise",
  "app/api/v1/contacts/[id]/crm-summary/route.ts GET": "reads the contact with the session first; 404 otherwise",
  "app/api/v1/contacts/[id]/proposals/route.ts GET": "the rows returned are the ones the session reads",
  "app/api/v1/conversations/[id]/participants/route.ts GET": "reads the conversation with the session first; 404 otherwise",
  "app/api/v1/messages/[id]/media/route.ts GET": "reads the message with the session before signing its file",
  "app/api/v1/pipelines/[id]/board/route.ts GET":
    "the service key only raises a notice for cards the session itself read",
  "app/api/v1/system/agent/route.ts POST": "called with a server credential, not by a signed-in person",
  "app/api/v1/webchat/mensagens/route.ts POST": "public widget: the visitor writes their own conversation",
  "app/actions/agents/acessosMcpDoContato.ts listarAcessosMcpDoContato": "admin only (ROLE_RANK check)",
  "app/actions/agents/acessosMcpDoContato.ts revogarAcessoMcpDoContato": "admin only (ROLE_RANK check)",
  "app/actions/agents/servidoresMcpDoAgente.ts removerServidorMcpDoAgente": "admin only (ROLE_RANK check)",
  "app/actions/agents/servidoresMcpDoAgente.ts salvarServidorMcpDoAgente": "admin only (ROLE_RANK check)",
};

const root = process.cwd();
const files = new Map<string, string>();
const collect = (dir: string): void => {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && !entry.name.startsWith(".")) collect(path);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      files.set(path, readFileSync(join(root, path), "utf8"));
    }
  }
};
["app", "lib", "components"].forEach(collect);
const hung = hangingTables(files.get("lib/database.types.ts")!);

describe("hidden contacts: nothing new goes around the session with the service key", () => {
  const found = unprovenEntries(files, hung);

  it("reads the tables that hang from a contact from the schema", () => {
    expect([...hung]).toEqual(expect.arrayContaining(["contacts", "messages", "crm_proposals", "agent_inbox_items"]));
    expect(hung.size).toBeGreaterThanOrEqual(73);
  });

  it("every entry point asks the session, or is listed with a reason", () => {
    const missing = found.filter((f) => !(f.entry in EXCEPTIONS)).map((f) => `${f.entry} -> ${f.tables.join(",")}`);
    expect(missing).toEqual([]);
  });

  it("no exception outlives its reason", () => {
    const entries = new Set(found.map((f) => f.entry));
    expect(Object.keys(EXCEPTIONS).filter((e) => !entries.has(e))).toEqual([]);
  });
});

describe("the fence itself", () => {
  const route = (body: string) =>
    unprovenEntries(
      new Map([
        ["app/api/v1/x/[id]/route.ts", `import { read } from "@/lib/x";\nexport async function GET() {\n${body}\n}`],
        ["lib/x.ts", `export async function read(db) { return db.from("contacts").select("*"); }`],
      ]),
      new Set(["contacts"]),
    ).map((f) => f.entry);
  const door = `await requireRole("agent");`;

  it("catches the service key handed to a helper", () => {
    expect(route(`${door} return read(createAdminClient());`)).toEqual(["app/api/v1/x/[id]/route.ts GET"]);
  });

  it("lets through the session client, the gate and managers", () => {
    expect(route(`${door} return read(await createClient());`)).toEqual([]);
    expect(route(`${door} await refuseUnseen(); return read(createAdminClient());`)).toEqual([]);
    expect(route(`await requireRole("manager"); return read(createAdminClient());`)).toEqual([]);
  });
});
