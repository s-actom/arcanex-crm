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
  "app/api/v1/ai/inbox/route.ts GET":
    "the session reads every notice returned; the service key only says at which date a page of the read ends",
  "app/api/v1/ai/inbox/[id]/route.ts PATCH": "reads the notice with the session first; 404 otherwise",
  "app/api/v1/ai/inbox/resolve-all/route.ts POST": "closes only the notices the session itself read",
  "app/api/v1/operacao/dia/route.ts GET":
    "the session reads the day; the service key only says at which date a page of the notices ends",
  "app/app/operacao/page.tsx page":
    "the session reads the day; the service key only says at which date a page of the notices ends",
  "app/api/v1/imports/route.ts GET":
    "a person reads with the session; the service key only works out what to hide from an API token",
  "app/api/v1/imports/[id]/route.ts GET":
    "a person reads with the session; the service key only works out what to hide from an API token",
  "app/api/v1/leads/[id]/next-action/route.ts POST":
    "reads the deal and the contact's state with the session first; 404 otherwise",
  "app/api/v1/mensagens-agendadas/modo-de-teste/route.ts GET":
    "reads the conversation with the session first; answers only yes or no",
  "app/app/ai/agents/[id]/_actions.ts saveAgentDraftAction": "company admin only; closes a notice about the agent itself",
  "app/api/v1/cadencias/[id]/inscricoes/[inscricaoId]/route.ts DELETE":
    "asks negocioVisivel (the session) about the enrollment's deal before changing it",
  "app/actions/ouvidoria/mudar-status-manifestacao.ts mudarStatusDaManifestacao":
    "ombudsman access only (acessoDaOuvidoria), and reads the record with the session before writing",
  "app/actions/settings/apagarDadosOperacionaisDaOrganizacao.ts apagarDadosOperacionaisDaOrganizacao":
    "company admin only, with MFA",
  "app/actions/settings/listarFerramentasMcpExternas.ts listarFerramentasMcpExternas":
    "platform admin only; lists the tools of the company server",
  "app/api/v1/agenda/enderecos/route.ts GET":
    "a person reads with the session; the other branch is an API token, never restricted",
  "app/api/v1/agenda/microsoft/calendarios/route.ts PATCH":
    "changes only the caller's own calendar connection",
  "app/api/v1/agenda/servicos/atualizar/route.ts POST":
    "answers only whether the run finished; returns no contact data",
  "app/api/v1/ai/cases/route.ts GET":
    "the service key only reads the cases of conversations the session itself lists",
  "app/api/v1/ai/followups/enrollments/route.ts GET":
    "the list is read with the session; the service key only computes whether the caller may enrol",
  "app/api/v1/channels/partner/templates/media/route.ts POST":
    "stores the header image the caller uploads; reads no contact file",
  "app/api/v1/channels/templates/media/route.ts POST":
    "stores the header image the caller uploads; reads no contact file",
  "app/api/v1/companies/[id]/contatos/route.ts POST":
    "reads and writes with the session; the service key only undoes rows this request created",
  "app/api/v1/contacts/compare/route.ts GET":
    "the service key only reads candidates of contacts the session already read",
  "app/api/v1/contacts/duplicates/route.ts GET":
    "contacts are paged with the session; the service key only reads extra data of those ids",
  "app/api/v1/contacts/import/agenda/route.ts POST":
    "only creates new contacts; existing ones are skipped and not returned",
  "app/api/v1/contacts/route.ts GET":
    "the service key serves API tokens only, never restricted",
  "app/api/v1/contacts/route.ts POST":
    "the service key serves API tokens and undoes rows this request created",
  "app/api/v1/hotelaria/entrada/[token]/route.ts POST":
    "outside notice authenticated by a path token, with no signed-in person",
  "app/api/v1/hotelaria/propriedades/[id]/route.ts GET":
    "manager and above (abrirPorta)",
  "app/api/v1/hotelaria/reservas/route.ts GET":
    "a person reads the bookings with the session; the service key serves API tokens",
  "app/api/v1/imports/route.ts POST":
    "the service key checks the member and sets the owner of the contacts this batch created",
  "app/api/v1/integrations/amigo/execute/route.ts POST":
    "checks the contact with the session first",
  "app/api/v1/integrations/amigo/links/route.ts GET":
    "checks the contact with the session first",
  "app/api/v1/integrations/amigo/links/route.ts POST":
    "checks the contact with the session first",
  "app/api/v1/leads/at-risk/route.ts GET":
    "a person reads with the session; the other branch is an API token of manager and above",
  "app/api/v1/leads/bulk/route.ts POST":
    "reads and changes with the session; the service key only records events of those rows",
  "app/api/v1/mcp-oauth/callback/[servidor]/route.ts GET":
    "public OAuth return opened by the contact; the authority is the single-use state, and the request row was written by the agent's own turn",
  "app/api/v1/mensagens-agendadas/route.ts POST":
    "reads the conversation with the session before writing",
  "app/api/v1/proposals/route.ts POST":
    "creates with the session; the service key only updates the proposal just created",
  "app/app/settings/conversoes/page.tsx page":
    "company admin only (ROLE_RANK check)",
  "app/api/v1/cold-call/resultado/route.ts POST": "reads the deal and the contact with the session first; 404 otherwise",
  "app/api/v1/contacts/[id]/avatar/route.ts GET": "reads the contact with the session first; 404 otherwise",
  "app/api/v1/contacts/[id]/crm-summary/route.ts GET": "reads the contact with the session first; 404 otherwise",
  "app/api/v1/contacts/[id]/proposals/route.ts GET": "the rows returned are the ones the session reads",
  "app/api/v1/conversations/[id]/participants/route.ts GET": "reads the conversation with the session first; 404 otherwise",
  "app/api/v1/messages/[id]/media/route.ts GET": "reads the message with the session before signing its file",
  "app/api/v1/pipelines/[id]/board/route.ts GET":
    "the service key only raises a notice for cards the session itself read",
  "app/api/v1/reports/painel-de-vendas/route.ts GET":
    "the rows returned are the ones the session reads; the service key only answers whether the origin of one of them has a recorded sale",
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
    expect([...hung]).toEqual(expect.arrayContaining(["contacts", "messages", "crm_proposals", "agent_inbox_items", "people", "company_people"]));
    expect(hung.size).toBeGreaterThanOrEqual(73);
  });

  it("every entry point asks the session, or is listed with a reason", () => {
    const missing = found.filter((f) => !(f.entry in EXCEPTIONS)).map((f) => `${f.entry} -> ${f.tables.join(",")}`);
    expect(missing).toEqual([]);
  });

  it("the board exception covers only the notice, not what the cards are built from", () => {
    const board = found.find((f) => f.entry === "app/api/v1/pipelines/[id]/board/route.ts GET");
    expect(board?.tables).toEqual(["agent_inbox_items"]);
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
