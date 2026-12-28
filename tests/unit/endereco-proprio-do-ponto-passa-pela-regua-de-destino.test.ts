/**
 * O ENDEREÇO PRÓPRIO DE UM PONTO DE IA PASSA PELA RÉGUA DE DESTINO EM TODO PROVEDOR.
 *
 * `ai_purpose_bindings.base_url` é gravado por quem administra a ORGANIZAÇÃO,
 * e a regra de destino de organização (`fetchParaDestinoDaOrganizacao`) diz
 * que endereço na rede do servidor não vale. Este arquivo cobra a regra em todo
 * provedor que aceita endereço próprio e em todo caminho que usa o ponto
 * (turno do agente, pontos de IA do app, embedding), pelo ponto único
 * `fetchDoEnderecoDoProvedor`.
 *
 * Técnica: SDK real, `globalThis.fetch` dublado, DNS dublado. A asserção é se
 * a chamada SAIU. O controle positivo (endereço público e endereço da
 * INSTALAÇÃO) prova que a régua não está recusando tudo.
 */
import { generateText, type LanguageModel } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dns = vi.hoisted(() => ({ mapa: { litellm: "172.18.0.9" } as Record<string, string> }));
vi.mock("node:dns/promises", () => {
  const lookup = vi.fn(async (nome: string) => [{ address: dns.mapa[nome] ?? "93.184.216.34", family: 4 }]);
  return { lookup, default: { lookup } };
});

// Banco dublado para os dois caminhos que leem o binding: `gateway-binding`
// (pontos de IA do app) e o resolvedor da chave de embedding.
const banco = vi.hoisted(() => ({
  bindings: [] as Array<Record<string, unknown>>,
  credenciais: [] as Array<Record<string, unknown>>,
  /** Código do erro na leitura de `ai_purpose_bindings`; `null` = a leitura funciona. */
  erroNoBinding: null as string | null,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const linhas =
        tabela === "ai_purpose_bindings" ? banco.bindings : tabela === "ai_provider_credentials" ? banco.credenciais : [];
      const filtros: Array<(l: Record<string, unknown>) => boolean> = [];
      const achadas = () => linhas.filter((l) => filtros.every((f) => f(l)));
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => {
          filtros.push((l) => l[coluna] === valor);
          return q;
        },
        not: () => q,
        order: () => q,
        limit: () => q,
        then: (ok: (v: { data: unknown; error: unknown }) => void) => ok({ data: achadas(), error: null }),
        maybeSingle: async () =>
          tabela === "ai_purpose_bindings" && banco.erroNoBinding !== null
            ? { data: null, error: { code: banco.erroNoBinding, message: "leitura falhou" } }
            : { data: achadas()[0] ?? null, error: null },
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/crypto/aes_gcm", () => ({
  decryptKey: () => "chave-da-organizacao",
  byteaToBuffer: (v: unknown) => v,
}));

import { createDefaultRegistry } from "@/lib/agent-engine/edge/llm/providers";

// O transporte preso ao endereço conferido tem teste próprio (`outbound-fetch.test.ts`).
vi.mock("@/lib/automation/outbound-fetch", () => ({
  CodificacaoNaoSuportadaError: class extends Error {},
  fetchNoEnderecoConferido: (url: string, init: RequestInit) => fetch(url, init),
}));

const ORG = "33333333-3333-4333-8333-333333333333";
const LOOPBACK = "http://127.0.0.1:4000/v1";
const PUBLICO = "https://gw.exemplo/v1";

let saidas: string[];
let pedidos: Array<{ url: string; chave: string | null; corpo: Record<string, unknown> }>;
let fetchOriginal: typeof globalThis.fetch;

beforeEach(() => {
  saidas = [];
  pedidos = [];
  banco.bindings = [];
  banco.credenciais = [];
  banco.erroNoBinding = null;
  fetchOriginal = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    saidas.push(url);
    pedidos.push({
      url,
      chave: new Headers(init?.headers).get("authorization"),
      corpo: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = fetchOriginal;
  vi.unstubAllEnvs();
});

/** Roda a chamada e devolve o erro (ou `null`); a resposta dublada não precisa ser válida. */
async function chamar(model: LanguageModel): Promise<string | null> {
  try {
    await generateText({ model, prompt: "oi", maxRetries: 0 });
    return null;
  } catch (erro) {
    return erro instanceof Error ? erro.message : String(erro);
  }
}

const MODELO: Record<string, string> = {
  openai: "gpt-4.1-nano",
  openrouter: "qwen3.8-flash",
  deepseek: "deepseek-chat",
  requesty: "openai/gpt-4o-mini",
  custom: "qualquer-modelo",
};
const COM_ENDERECO_PROPRIO = Object.keys(MODELO);

describe("turno do agente (registry do agent-engine)", () => {
  const registry = createDefaultRegistry();

  it.each(COM_ENDERECO_PROPRIO)("%s: endereço da organização na rede do servidor não recebe a chamada", async (p) => {
    const erro = await chamar(registry[p]!("sk-x", MODELO[p]!, LOOPBACK));
    expect(erro).toMatch(/unsafe_url:/);
    expect(saidas, `${p} chamou ${LOOPBACK}`).toEqual([]);
  });

  it.each(COM_ENDERECO_PROPRIO)("%s: endereço público da organização segue (controle)", async (p) => {
    await chamar(registry[p]!("sk-x", MODELO[p]!, PUBLICO));
    expect(saidas.map((u) => new URL(u).host)).toEqual(["gw.exemplo"]);
  });

  it("o endereço da INSTALAÇÃO não passa pela régua da organização (controle)", async () => {
    vi.stubEnv("OPENROUTER_BASE_URL", "http://litellm:4000/v1");
    vi.resetModules();
    const { createDefaultRegistry: novo } = await import("@/lib/agent-engine/edge/llm/providers");
    await chamar(novo().openrouter!("sk-x", MODELO.openrouter!));
    expect(saidas.map((u) => new URL(u).host)).toEqual(["litellm:4000"]);
  });
});

describe("pontos de IA do app (gateway-binding)", () => {
  it.each(["openai", "openrouter", "deepseek", "requesty"])(
    "%s: endereço da organização na rede do servidor não recebe a chamada",
    async (p) => {
      banco.bindings = [
        { organization_id: ORG, purpose: "sentiment_classify", is_enabled: true, provider: p, credential_id: "cred-1", model_id: MODELO[p], base_url: LOOPBACK },
      ];
      banco.credenciais = [{ id: "cred-1", organization_id: ORG, provider: p, is_active: true }];
      const { resolverModeloDoPonto } = await import("@/lib/ai/gateway-binding");
      const r = await resolverModeloDoPonto("sentiment_classify", ORG, "anthropic/claude-haiku-4-5");
      expect(r?.origem).toBe("binding");
      expect(await chamar(r!.model)).toMatch(/unsafe_url:/);
      expect(saidas, `${p} chamou ${LOOPBACK}`).toEqual([]);
    },
  );
});

/**
 * A OPENAI COM ENDEREÇO PRÓPRIO, NAS DUAS FÁBRICAS.
 *
 * Até à 1.3.1 as duas ignoravam o endereço que o painel gravava e ligavam
 * sempre a api.openai.com. A tabela roda cada caso nas duas para que uma não
 * volte a divergir da outra.
 */
const FABRICAS: Array<[string, (modelo: string, baseUrl: string | null) => Promise<LanguageModel>]> = [
  ["registry", async (modelo, baseUrl) => createDefaultRegistry().openai!("chave-da-organizacao", modelo, baseUrl ?? undefined)],
  [
    "gateway-binding",
    async (modelo, baseUrl) => {
      banco.bindings = [
        { organization_id: ORG, purpose: "sentiment_classify", is_enabled: true, provider: "openai", credential_id: "cred-1", model_id: modelo, base_url: baseUrl },
      ];
      banco.credenciais = [{ id: "cred-1", organization_id: ORG, provider: "openai", is_active: true }];
      const { resolverModeloDoPonto } = await import("@/lib/ai/gateway-binding");
      const r = await resolverModeloDoPonto("sentiment_classify", ORG, "anthropic/claude-haiku-4-5");
      expect(r?.origem).toBe("binding");
      return r!.model;
    },
  ],
];

describe.each(FABRICAS)("openai com endereço próprio (%s)", (_nome, criar) => {
  it("endereço público recebe a chamada em Chat Completions, com a chave, e nada vai à OpenAI", async () => {
    await chamar(await criar("gpt-4.1-nano", PUBLICO));
    expect(pedidos.map((p) => [p.url, p.chave])).toEqual([
      ["https://gw.exemplo/v1/chat/completions", "Bearer chave-da-organizacao"],
    ]);
  });

  it("sem endereço: a Responses API de sempre", async () => {
    await chamar(await criar("gpt-4.1-nano", null));
    expect(saidas).toEqual(["https://api.openai.com/v1/responses"]);
  });

  it.each([
    ["https://api.openai.com", "https://api.openai.com/v1/responses"],
    ["https://api.openai.com/", "https://api.openai.com/v1/responses"],
    ["https://api.openai.com/v1", "https://api.openai.com/v1/responses"],
    ["https://api.openai.com/v1/", "https://api.openai.com/v1/responses"],
    ["https://api.openai.com/v1/chat/completions", "https://api.openai.com/v1/responses"],
    ["https://API.OpenAI.com:443/v1", "https://api.openai.com/v1/responses"],
    ["http://api.openai.com/v1", "https://api.openai.com/v1/responses"],
    ["https://eu.api.openai.com/v1/", "https://eu.api.openai.com/v1/responses"],
  ])("endereço oficial gravado como %s continua a responder", async (gravado, esperado) => {
    await chamar(await criar("gpt-4.1-nano", gravado));
    expect(saidas).toEqual([esperado]);
  });

  it.each([
    "https://api.openai.com.exemplo/v1",
    "https://xapi.openai.com/v1",
    "https://api.openai.com:8443/v1",
  ])("%s não é o endereço oficial: vale como está, em Chat Completions", async (parecido) => {
    await chamar(await criar("gpt-4.1-nano", parecido));
    expect(saidas).toEqual([`${parecido}/chat/completions`]);
  });

  it.each(["isto-nao-e-um-endereco", "ftp://gw.exemplo/v1", "https://ana:segredo@api.openai.com/v1"])(
    "endereço que não serve (%s) falha, não troca de destino",
    async (ruim) => {
      expect(await chamar(await criar("gpt-4.1-nano", ruim))).toMatch(/unsafe_url:|egress bloqueado/);
      expect(saidas).toEqual([]);
    },
  );

  it("o endereço oficial também passa pela régua de destino", async () => {
    dns.mapa["eu.api.openai.com"] = "10.0.0.7";
    try {
      expect(await chamar(await criar("gpt-4.1-nano", "https://eu.api.openai.com/v1"))).toMatch(/unsafe_url:/);
      expect(saidas).toEqual([]);
    } finally {
      delete dns.mapa["eu.api.openai.com"];
    }
  });
});

/**
 * SEM CHAVE OU SEM LEITURA, O PONTO PARA: nunca troca de destino.
 *
 * A instalação tem chaves próprias em todos os casos, para que qualquer queda
 * tivesse para onde ir.
 */
describe("openai com endereço próprio não cai em outro destino (gateway-binding)", () => {
  const ponto = (extra: Record<string, unknown> = {}) => ({
    organization_id: ORG, purpose: "sentiment_classify", is_enabled: true, provider: "openai",
    credential_id: null, model_id: "gpt-4.1-nano", base_url: PUBLICO, ...extra,
  });
  const resolver = async () => {
    const { resolverModeloDoPonto } = await import("@/lib/ai/gateway-binding");
    return resolverModeloDoPonto("sentiment_classify", ORG, "anthropic/claude-haiku-4-5", {
      naFaltaUsarOPadraoDaOrganizacao: true,
    });
  };
  beforeEach(() => {
    vi.stubEnv("ANTHROPIC_API_KEY", "chave-da-instalacao");
    vi.stubEnv("OPENAI_API_KEY", "chave-da-instalacao");
    vi.resetModules(); // `lib/env` lê o ambiente ao carregar
  });

  it("chave automática: a credencial OpenAI da empresa vai ao endereço configurado", async () => {
    banco.bindings = [ponto()];
    banco.credenciais = [{ id: "cred-1", organization_id: ORG, provider: "openai", is_active: true }];
    const r = await resolver();
    expect(r?.origem).toBe("binding");
    await chamar(r!.model);
    expect(pedidos.map((p) => [p.url, p.chave])).toEqual([
      ["https://gw.exemplo/v1/chat/completions", "Bearer chave-da-organizacao"],
    ]);
  });

  it.each([null, "cred-apagada"])("sem chave utilizável (credential_id %s): não há modelo", async (credential_id) => {
    banco.bindings = [ponto({ credential_id })];
    expect(await resolver()).toBeNull();
  });

  it("endereço oficial sem chave continua a cair no padrão (controle)", async () => {
    banco.bindings = [ponto({ base_url: "https://api.openai.com/v1" })];
    expect((await resolver())?.origem).toBe("padrao");
  });

  it.each(["openrouter", "deepseek", "requesty", "custom"])("%s com endereço próprio e sem chave: não há modelo", async (provider) => {
    banco.bindings = [ponto({ provider, credential_id: "cred-apagada", model_id: MODELO[provider] })];
    expect(await resolver()).toBeNull();
  });

  it.each([
    ["openrouter", "https://openrouter.ai/api/v1"],
    ["deepseek", "https://api.deepseek.com/v1"],
    ["requesty", "https://router.requesty.ai/v1"],
    ["openrouter", null],
  ])("%s no endereço do fornecedor (%s) continua a cair no padrão (controle)", async (provider, base_url) => {
    banco.bindings = [ponto({ provider, base_url, credential_id: "cred-apagada", model_id: MODELO[provider] })];
    expect((await resolver())?.origem).toBe("padrao");
  });

  it("personalizado com o endereço só na credencial: a chamada vai para ele", async () => {
    banco.bindings = [ponto({ provider: "custom", credential_id: "cred-gw", base_url: null })];
    banco.credenciais = [{ id: "cred-gw", organization_id: ORG, provider: "custom", base_url: PUBLICO, is_active: true }];
    const r = await resolver();
    expect(r?.origem).toBe("binding");
    await chamar(r!.model);
    expect(saidas).toEqual(["https://gw.exemplo/v1/chat/completions"]);
  });

  it("a credencial escolhida é de outro provedor: a chave dela não vai ao endereço do ponto", async () => {
    banco.bindings = [ponto({ credential_id: "cred-outra" })];
    banco.credenciais = [{ id: "cred-outra", organization_id: ORG, provider: "anthropic", is_active: true }];
    expect(await resolver()).toBeNull();
  });

  it("personalizado sem endereço nenhum: não há modelo", async () => {
    banco.bindings = [ponto({ provider: "custom", credential_id: "cred-gw", base_url: null })];
    banco.credenciais = [{ id: "cred-gw", organization_id: ORG, provider: "custom", base_url: null, is_active: true }];
    expect(await resolver()).toBeNull();
  });

  it("leitura do ponto falhou: erro, para tentar de novo, e não o padrão", async () => {
    banco.erroNoBinding = "57P01";
    await expect(resolver()).rejects.toThrow(/leitura falhou/);
  });

  it("tabela ausente (clone sem o baseline) continua no padrão (controle)", async () => {
    banco.erroNoBinding = "PGRST205";
    expect((await resolver())?.origem).toBe("padrao");
  });
});

describe("OPENAI_REASONING_EFFORT é só do endereço oficial", () => {
  const registry = createDefaultRegistry({ openaiReasoningEffort: "low" });

  it.each([undefined, "https://api.openai.com", "https://eu.api.openai.com/v1"])("%s recebe o esforço", async (baseUrl) => {
    await chamar(registry.openai!("sk-x", "gpt-6-luna", baseUrl));
    expect(pedidos[0]?.corpo.reasoning).toMatchObject({ effort: "low" });
  });

  it("serviço compatível não recebe o campo", async () => {
    await chamar(registry.openai!("sk-x", "gpt-6-luna", PUBLICO));
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0]?.corpo).not.toHaveProperty("reasoning");
    expect(pedidos[0]?.corpo).not.toHaveProperty("reasoning_effort");
  });
});

describe("embedding (base de conhecimento)", () => {
  function bindingDeEmbedding(baseUrl: string | null) {
    banco.bindings = [
      { organization_id: ORG, purpose: "embedding_indexar", is_enabled: true, credential_id: "cred-1", model_id: "openai/text-embedding-3-small", base_url: baseUrl },
    ];
    banco.credenciais = [
      { id: "cred-1", organization_id: ORG, provider: "openrouter", label: "x", api_key_encrypted: "x", api_key_iv: "x", api_key_tag: "x", is_active: true },
    ];
  }

  it("endereço da organização na rede do servidor não recebe a chamada", async () => {
    bindingDeEmbedding(LOOPBACK);
    const { embedText } = await import("@/lib/ai/embed");
    await expect(embedText("oi", { organizationId: ORG, ponto: "embedding_indexar" })).rejects.toThrow(/unsafe_url:/);
    expect(saidas, `embedding chamou ${LOOPBACK}`).toEqual([]);
  });

  it("endereço público da organização segue (controle)", async () => {
    bindingDeEmbedding(PUBLICO);
    const { embedText } = await import("@/lib/ai/embed");
    await embedText("oi", { organizationId: ORG, ponto: "embedding_indexar" }).catch(() => null);
    expect(saidas.map((u) => new URL(u).host)).toEqual(["gw.exemplo"]);
  });
});
