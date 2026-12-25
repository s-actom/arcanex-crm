/**
 * A read that fails is not "does not exist": 500 with the request reference and the
 * cause in the log. A missing row keeps answering 404 / 422.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";
import { codigoDoEscopo, statusDoEscopo, validarEscopoDaVersao } from "@/lib/ai/agents/escopo";
import { publishAgentVersion } from "@/lib/ai/agents/publish";
import { crmGetAiAgentTurn, crmGetAiAgentVersion } from "@/lib/mcp/tools/agentes";
import { POST } from "@/app/api/v1/ai/agents/[id]/versions/route";
import { POST as reconcile } from "@/app/api/v1/ai/agents/[id]/reconcile/route";
import { PATCH } from "@/app/api/v1/ai/agents/[id]/versions/[vid]/route";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/instalacao/ambiente", () => ({ lerAmbiente: () => ({ chavesDeProvedor: { anthropic: true } }) }));
vi.mock("@/lib/ai/agents/aviso-de-rascunho-por-aplicativo", () => ({ avisaRascunhoPorAplicativo: vi.fn() }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(async () => ({
    ok: true,
    organizationId: "22222222-2222-4222-8222-222222222222",
    actor: { type: "user", id: "11111111-1111-4111-8111-111111111111" },
    supabase: {},
    idioma: "pt-BR",
  })),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const VERSION = "44444444-4444-4444-8444-444444444444";
const CAUSE = "sentinel-read-failure";

type Answer = { data?: unknown; error?: { message: string; code?: string } | null };
/** Answers by table and selected columns; anything not listed is an empty success. */
function db(answer: (table: string, columns: string) => Answer | undefined, rpc: Answer = {}) {
  return {
    from: (table: string) => {
      let columns = "";
      const result = () => ({ data: null, error: null, ...answer(table, columns) });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chain: any = {
        select: (c: string) => ((columns = c), chain),
        eq: () => chain,
        in: () => chain,
        or: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => result(),
        single: async () => result(),
        then: (r: (v: unknown) => unknown) => Promise.resolve(result()).then(r),
      };
      return chain;
    },
    rpc: async () => ({ data: null, error: null, ...rpc }),
  };
}
const failure: Answer = { error: { message: CAUSE, code: "57014" } };
const logged = () => JSON.stringify(vi.mocked(logger.error).mock.calls);

beforeEach(() => vi.clearAllMocks());

describe("validarEscopoDaVersao", () => {
  it.each([
    ["crm_pipelines", { pipeline_ids: [VERSION] }],
    ["ai_knowledge_sources", { knowledge_source_ids: [VERSION] }],
    ["skill_pointers", { skill_names: ["x"] }],
    ["ai_provider_credentials", { credential_id: VERSION }],
    ["channel_sessions", { channel_session_id: VERSION }],
  ])("a failed read of %s is a 500, not a 422", async (table, scope) => {
    const r = await validarEscopoDaVersao(db((t) => (t === table ? failure : undefined)) as never, ORG, scope, "req-1");

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect([codigoDoEscopo(r), statusDoEscopo(r)]).toEqual(["internal_error", 500]);
    expect(logged()).toContain(CAUSE);
    expect(logged()).toContain("req-1");
  });

  it("CONTROL: a missing id is still 422", async () => {
    const r = await validarEscopoDaVersao(db(() => ({ data: [] })) as never, ORG, { pipeline_ids: [VERSION] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect([codigoDoEscopo(r), statusDoEscopo(r)]).toEqual(["validation_failed", 422]);
  });
});

const post = () =>
  POST(
    new NextRequest("http://localhost/x", {
      method: "POST",
      body: JSON.stringify({
        system_prompt: "You are the assistant of this shop.",
        provider: "anthropic",
        model: "m",
        credential_id: null,
        channel_session_id: null,
      }),
    }),
    { params: Promise.resolve({ id: AGENT }) },
  );
const patch = () =>
  PATCH(new NextRequest("http://localhost/x", { method: "PATCH", body: JSON.stringify({ model: "m" }) }), {
    params: Promise.resolve({ id: AGENT, vid: VERSION }),
  });
const agentRow = { id: AGENT, kind: "mcp_agent", archived_at: null, published_version_id: null };

describe("version routes", () => {
  it.each([
    ["the agent", (t: string) => (t === "ai_agents" ? failure : undefined)],
    [
      "the highest version number",
      (t: string, c: string) =>
        t === "ai_agents" ? { data: agentRow } : c === "version_number" ? failure : { data: [] },
    ],
  ])("POST: failure reading %s answers 500 with the request id and logs the cause", async (_n, answer) => {
    vi.mocked(createAdminClient).mockReturnValue(db(answer) as never);

    const res = await post();
    const body = await res.text();

    expect(res.status).toBe(500);
    expect(body).not.toContain(CAUSE);
    expect(logged()).toContain(CAUSE);
    expect(logged()).toContain(res.headers.get("X-Request-Id"));
  });

  it("POST CONTROL: no such agent is 404", async () => {
    vi.mocked(createAdminClient).mockReturnValue(db(() => undefined) as never);
    expect((await post()).status).toBe(404);
  });

  it("PATCH: failure reading the version answers 500", async () => {
    vi.mocked(createAdminClient).mockReturnValue(db(() => failure) as never);
    const res = await patch();
    expect(res.status).toBe(500);
    expect(logged()).toContain(CAUSE);
    expect(logged()).toContain(res.headers.get("X-Request-Id"));
  });

  it("PATCH CONTROL: no such version is 404", async () => {
    vi.mocked(createAdminClient).mockReturnValue(db(() => undefined) as never);
    expect((await patch()).status).toBe(404);
  });
});

describe("crm_get_ai_agent_version", () => {
  const read = (version: Answer) =>
    crmGetAiAgentVersion.handler(
      { agent_id: AGENT, versao: 1 },
      {
        organizationId: ORG,
        requestId: "req-2",
        supabase: db((t, c) => {
          if (t === "ai_agents") return { data: [{ ...agentRow, name: "a" }] };
          if (c.includes("system_prompt")) return version;
          return { data: [{ id: VERSION, agent_id: AGENT, version_number: 1, status: "draft" }] };
        }),
      } as never,
    ) as Promise<{ erro: string; mensagem: string }>;

  it("failed read: falha_na_leitura with the request id", async () => {
    const r = await read(failure);
    expect(r.erro).toBe("falha_na_leitura");
    expect(r.mensagem).toContain("req-2");
    expect(logged()).toContain(CAUSE);
  });

  it("CONTROL: no row is versao_nao_encontrada", async () => {
    expect((await read({ data: null })).erro).toBe("versao_nao_encontrada");
  });
});

describe("crm_get_ai_agent_turn", () => {
  const read = (conversation: Answer) =>
    crmGetAiAgentTurn.handler(
      { conversation_id: VERSION, limite: 1 },
      { organizationId: ORG, requestId: "req-3", supabase: db((t) => (t === "conversations" ? conversation : undefined)) } as never,
    ) as Promise<{ erro: string; mensagem: string }>;

  it("failed read: falha_na_leitura; no row: conversa_nao_encontrada", async () => {
    const failed = await read(failure);
    expect(failed.erro).toBe("falha_na_leitura");
    expect(failed.mensagem).toContain("req-3");
    expect((await read({ data: null })).erro).toBe("conversa_nao_encontrada");
  });

  it.each(["ai_agent_versions", "messages"])("failed read of %s is not an empty answer", async (failing) => {
    const run = { id: AGENT, agent_id: AGENT, agent_version_id: VERSION, created_at: "2026-12-25T10:00:00Z" };
    const r = (await crmGetAiAgentTurn.handler(
      { conversation_id: VERSION, limite: 1 },
      {
        organizationId: ORG,
        requestId: "req-3",
        actor: { type: "user", id: AGENT, role: "admin" },
        supabase: db((t) => (t === failing ? failure : { data: t === "conversations" ? { id: VERSION } : [run] })),
      } as never,
    )) as { erro: string; mensagem: string };
    expect(r.erro).toBe("falha_na_leitura");
    expect(r.mensagem).toContain("req-3");
  });
});

describe("POST reconcile", () => {
  const post = async (agent: Answer) => {
    vi.mocked(createAdminClient).mockReturnValue(db((t) => (t === "ai_agents" ? agent : undefined)) as never);
    return reconcile(
      new NextRequest(`https://crm.example.com/api/v1/ai/agents/${AGENT}/reconcile`, {
        method: "POST",
        body: JSON.stringify({ channel_id: VERSION, provider: "anthropic", model: "m", credential_id: null }),
      }),
      { params: Promise.resolve({ id: AGENT }) },
    );
  };

  it("failed read of the agent is 500; no such agent is 404", async () => {
    expect((await post(failure)).status).toBe(500);
    expect((await post({ data: null })).status).toBe(404);
  });

  // 422 tells the person to change a choice that was right.
  it("a read that fails while publishing is 500, not 422", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      db((t) => (t === "ai_agents" ? { data: { id: AGENT, kind: "rag_bot", published_version_id: null, archived_at: null } }
        : t === "channel_sessions" ? { data: { id: VERSION, status: "WORKING" } }
        : t === "ai_models" ? failure : undefined)) as never);
    const r = await reconcile(
      new NextRequest(`https://crm.example.com/api/v1/ai/agents/${AGENT}/reconcile`, {
        method: "POST",
        body: JSON.stringify({ channel_id: VERSION, provider: "anthropic", model: "m", credential_id: null }),
      }),
      { params: Promise.resolve({ id: AGENT }) },
    );
    expect(r.status).toBe(500);
    expect((await r.json()).error.code).toBe("internal_error");
    expect(logged()).toContain("reconcile.publicar");
  });
});

describe("publishAgentVersion", () => {
  it("an unknown RPC error goes to the log with its cause", async () => {
    const admin = db(() => ({ data: { provider: "anthropic", credential_id: VERSION } }), failure);

    const r = await publishAgentVersion(admin as never, {
      orgId: ORG,
      agentId: AGENT,
      versionId: VERSION,
      quemPublicou: { requestId: "req-3" },
    });

    expect(r).toMatchObject({ ok: false, code: "internal_error" });
    expect(logged()).toContain(CAUSE);
    expect(logged()).toContain("req-3");
  });
});
