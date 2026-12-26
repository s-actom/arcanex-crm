// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { PROVIDERS_DE_TELEFONE } from "@/lib/channels/capabilities";
import { limparMemoCheckExists } from "@/lib/waha/resolve-contact-whatsapp-id";
import { criarDubleDoHandler } from "@/tests/helpers/duble-do-handler";

/**
 * The colleague invited to a conversation answers it without seeing the contact's record. The session brings the
 * contact as null: the address, the block and the personal mark come from the server, in the same organization.
 */
const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";

const servidor = vi.hoisted(() => ({
  contacto: {} as Record<string, unknown> | null,
  erro: null as { message: string } | null,
  filtros: [] as Array<[string, string, unknown]>,
  escritas: [] as Array<[string, Record<string, unknown>]>,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }) }) },
    from: (tabela: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "order", "limit", "is", "not", "in", "or"]) q[m] = () => q;
      q.update = (dados: Record<string, unknown>) => {
        servidor.escritas.push([tabela, dados]);
        return q;
      };
      q.eq = (coluna: string, valor: unknown) => {
        servidor.filtros.push([tabela, coluna, valor]);
        return q;
      };
      const r = () => (tabela === "contacts" ? { data: servidor.contacto, error: servidor.erro } : { data: null, error: null });
      q.maybeSingle = async () => r();
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve(r()).then(ok);
      return q;
    },
  }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

const COMUM = {
  phone_number: "+12025550123",
  wa_identity: null,
  wa_lid: null,
  social_identity: null,
  is_blocked: false,
  is_personal: false,
  personal_owner_user_id: null,
};

beforeEach(() => {
  servidor.contacto = COMUM;
  servidor.erro = null;
  servidor.filtros.length = 0;
  servidor.escritas.length = 0;
  vi.stubEnv("WAHA_API_BASE_URL", "http://canal-fixture.test");
  vi.stubEnv("WAHA_API_KEY", "fixture");
});
afterEach(() => {
  limparMemoCheckExists();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function enviar(
  actor: Parameters<typeof sendMessageHandler>[1]["actor"] = { type: "user", id: "55555555-5555-4555-8555-555555555555" },
  linhas = 0,
  recusado = false,
  semRegisto = false,
) {
  const fetcher = vi.fn(async (url: string | URL | Request, _init?: RequestInit) =>
    String(url).includes("check-exists")
      ? Response.json({ numberExists: true })
      : Response.json({ id: "mensagem-fixture" }, { status: recusado ? 422 : 200 }),
  );
  vi.stubGlobal("fetch", fetcher);
  const { supabase } = criarDubleDoHandler({
    conversation: {
      id: CONV,
      organization_id: ORG,
      contact_id: CONTACT,
      channel_session_id: "44444444-4444-4444-8444-444444444444",
      is_group: false,
      group_chat_id: null,
      contacts: null,
      channel_sessions: { provider: PROVIDERS_DE_TELEFONE[0], waha_session_name: "fixture", status: "WORKING", archived_at: null },
    },
  });
  // What the database answers her session: the update of the conversation reaches no row, and is no error.
  const from = supabase.from.bind(supabase);
  supabase.from = ((tabela: string) => {
    const q = from(tabela as never) as unknown as { update: (dados: never) => PromiseLike<unknown> };
    const update = q.update;
    if (tabela === "messages" && semRegisto) {
      const falha: Record<string, unknown> = { maybeSingle: async () => ({ data: null, error: { message: "timeout" } }) };
      falha.eq = falha.select = () => falha;
      q.update = (dados) => ((dados as { status?: string }).status === "failed" ? falha : update.call(q, dados)) as never;
    }
    if (tabela !== "conversations") return q;
    q.update = (dados) => {
      const cadeia = update(dados);
      const then = cadeia.then.bind(cadeia);
      cadeia.then = ((ok: (v: unknown) => unknown) => then((r) => ok({ ...(r as object), count: linhas }))) as never;
      return cadeia;
    };
    return q;
  }) as never;
  const resultado = await sendMessageHandler(
    supabase,
    { organization_id: ORG, actor, requestId: "convidada-fixture" },
    { conversation_id: CONV, type: "text", body: "Teste isolado" },
  ).catch((e: unknown) => e as { status?: unknown; error_code?: unknown });
  const saiu = fetcher.mock.calls.find(([url]) => String(url).includes("/api/sendText"));
  return { resultado, saiu };
}

it("the answer goes to the contact's number, read in the conversation's organization", async () => {
  const { resultado, saiu } = await enviar();

  expect(resultado.status).toBe("sent");
  expect(String(saiu?.[1]?.body)).toContain("12025550123");
  expect(servidor.filtros).toContainEqual(["contacts", "id", CONTACT]);
  expect(servidor.filtros).toContainEqual(["contacts", "organization_id", ORG]);
});

it.each([
  ["blocked", { ...COMUM, is_blocked: true }],
  ["someone's personal contact", { ...COMUM, is_personal: true, personal_owner_user_id: "66666666-6666-4666-8666-666666666666" }],
])("%s: nothing is sent", async (_caso, contacto) => {
  servidor.contacto = contacto;
  const { resultado, saiu } = await enviar();

  expect(saiu).toBeUndefined();
  expect(resultado.status).not.toBe("sent");
});

it("the server cannot read the contact: nothing is sent, and the failure surfaces", async () => {
  servidor.contacto = null;
  servidor.erro = { message: "timeout" };
  const { resultado, saiu } = await enviar();

  expect(saiu).toBeUndefined();
  expect(resultado.status).toBe(500);
});

it("a token does not get the record its own client left out", async () => {
  await enviar({ type: "api_token", id: "tok-1" });
  expect(servidor.filtros.filter(([tabela]) => tabela === "contacts")).toEqual([]);
});

it("her answer leaves the queue and holds the AI back: the server writes what her session may not", async () => {
  const { resultado } = await enviar();

  expect(resultado.status).toBe("sent");
  const naConversa = servidor.escritas.filter(([tabela]) => tabela === "conversations").map(([, dados]) => dados);
  expect(naConversa).toContainEqual(expect.objectContaining({ last_outbound_at: expect.any(String) }));
  expect(naConversa).toContainEqual({ bot_silenced_until: expect.any(String) });
  expect(servidor.filtros).toContainEqual(["conversations", "id", CONV]);
  expect(servidor.filtros).toContainEqual(["conversations", "organization_id", ORG]);
});

it("an answer the channel refused did not reach the customer: the conversation stays in the queue, and the AI is free", async () => {
  const { resultado, saiu } = await enviar(undefined, 0, true);

  expect(saiu).toBeDefined();
  expect(resultado.status).toBe("failed");
  expect(servidor.escritas.filter(([tabela]) => tabela === "conversations")).toEqual([]);
});

it("the refusal could not be recorded either: the answer still did not reach the customer", async () => {
  await enviar(undefined, 0, true, true);

  expect(servidor.escritas.filter(([tabela]) => tabela === "conversations")).toEqual([]);
});

it.each([
  ["CONTROL: whoever may change the conversation writes it in their own session", undefined, 1],
  ["a token never gets the server's hand", { type: "api_token" as const, id: "tok-1" }, 0],
])("%s", async (_caso, actor, linhas) => {
  await enviar(actor, linhas);
  expect(servidor.escritas.filter(([tabela]) => tabela === "conversations")).toEqual([]);
});
