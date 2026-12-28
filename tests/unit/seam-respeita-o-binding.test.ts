/**
 * O SEAM OBEDECE AO PAINEL — provado no ponto onde o modelo é instanciado.
 *
 * A suíte inteira (2984 testes) continuou verde depois de plugar o resolvedor
 * no seam, e isso não é boa notícia sozinha: significa que nenhum teste
 * existente exercita o caminho novo. Eles usam um `pg.Pool` fingido que não
 * responde à consulta de binding, então a leitura falha, o seam cai no padrão,
 * e o comportamento observado é o de antes. Verde por ausência, não por acerto.
 *
 * Este arquivo fecha esse buraco pelo único lugar que não mente: o argumento
 * que chega à FÁBRICA de modelo do registry. É lá que a escolha vira uma
 * chamada de verdade — asserção sobre o retorno de `runModelCall` passaria
 * mesmo se o provider instanciado fosse outro.
 */
import { describe, expect, it, vi } from "vitest";

import { encryptKey } from "@/lib/crypto/aes_gcm";
import { pontosDoAssistente } from "@/lib/assistente-gerencial/pontos";
import { runModelCall } from "@/lib/agent-engine/edge/llm/run-model-call";

vi.mock(import("@/lib/env"), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, env: { ...original.env, AI_CRED_AES_KEY: Buffer.alloc(32, 1).toString("base64") } };
});

const ORG = "11111111-1111-4111-8111-111111111111";

interface LinhaBinding {
  provider: string;
  credential_id: string | null;
  model_id: string;
  base_url: string | null;
  is_enabled: boolean;
}

/**
 * `pg.Pool` fingido que responde às três consultas do caminho: config da org,
 * binding do ponto e o insert em `llm_calls`. Distinguir por trecho do SQL é
 * frágil de propósito — se o seam trocar a consulta, o teste quebra alto em vez
 * de silenciosamente devolver `undefined` e voltar ao caminho padrão.
 */
function poolFalso(opts: {
  binding?: LinhaBinding | null;
  llmSettings?: Record<string, unknown>;
  erroNoBinding?: Error;
  credencialOpenai?: boolean;
  /** Credencial do provedor personalizado: a chave e o endereço dela. */
  credencialCustom?: { id: string; base_url: string };
  /** Credencial fixa do agente, do provedor `openai`. */
  credencialDoAgente?: string;
}) {
  const inserts: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("settings->'llm'")) {
      return {
        rows: [
          {
            llm: opts.llmSettings ?? {
              provider: "anthropic",
              default_model: "claude-padrao-da-org",
              params: {},
              enabled_models: [],
              monthly_budget_cents: null,
            },
          },
        ],
      };
    }
    if (sql.includes("from ai_purpose_bindings")) {
      if (opts.erroNoBinding) throw opts.erroNoBinding;
      return { rows: opts.binding ? [opts.binding] : [] };
    }
    if (sql.includes("from ai_provider_credentials")) {
      if (opts.credencialDoAgente && params[1] === opts.credencialDoAgente) {
        if (params[2] !== null && params[2] !== "openai") return { rows: [] };
        const chave = encryptKey("chave-do-agente");
        return { rows: [{ id: opts.credencialDoAgente, api_key_encrypted: chave.ciphertext, api_key_iv: chave.iv, api_key_tag: chave.tag }] };
      }
      const custom = opts.credencialCustom;
      if (custom && sql.includes("select base_url")) return { rows: [{ base_url: custom.base_url }] };
      if (custom && params[0] === ORG && (params[1] === "custom" || params[1] === custom.id)) {
        const chave = encryptKey("chave-do-gateway");
        return { rows: [{ id: custom.id, api_key_encrypted: chave.ciphertext, api_key_iv: chave.iv, api_key_tag: chave.tag }] };
      }
      if (opts.credencialOpenai && params[0] === ORG && params[1] === "openai") {
        const chave = encryptKey("chave-da-empresa");
        return { rows: [{ api_key_encrypted: chave.ciphertext, api_key_iv: chave.iv, api_key_tag: chave.tag }] };
      }
      return { rows: [] }; // sem BYOK → cai na chave de plataforma
    }
    if (sql.includes("insert into llm_calls")) {
      inserts.push({ sql, params });
      return { rows: [{ id: "call-1" }] };
    }
    return { rows: [] };
  });
  return { pool: { query } as never, inserts, query };
}

/** Registry que registra COM O QUE foi chamado — o ponto de verdade. */
function registrySpiao() {
  const chamadas: Array<{ provider: string; apiKey: string; modelId: string; baseUrl?: string }> = [];
  const fabrica = (provider: string) => (apiKey: string, modelId: string, baseUrl?: string) => {
    chamadas.push({ provider, apiKey, modelId, baseUrl });
    return {
      specificationVersion: "v3",
      provider,
      modelId,
      doGenerate: async () => ({
        content: [{ type: "text", text: "ok" }],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      }),
    } as never;
  };
  return {
    chamadas,
    registry: {
      anthropic: fabrica("anthropic"),
      openai: fabrica("openai"),
      openrouter: fabrica("openrouter"),
      custom: fabrica("custom"),
    },
  };
}

const cfg = { anthropicApiKey: "chave-anthropic", openaiApiKey: "chave-openai", cacheTtl: "1h" as const };

async function rodar(opts: Parameters<typeof poolFalso>[0] & { purpose: string; model?: string }) {
  const { pool, inserts } = poolFalso(opts);
  const { registry, chamadas } = registrySpiao();
  const r = await runModelCall(
    pool,
    cfg,
    {
      tenantId: ORG,
      purpose: opts.purpose,
      messages: [{ role: "user", content: "oi" }],
      ...(opts.model !== undefined ? { model: opts.model } : {}),
    },
    { registry },
  );
  return { resultado: r, chamadas, inserts };
}

describe("o seam usa o modelo que o painel escolheu", () => {
  it("sem binding, nada muda — segue o padrão da organização", () => {
    // A recíproca de tudo abaixo. Sem ela, um seam que ignorasse o painel por
    // completo passaria neste arquivo inteiro se os outros testes fossem
    // escritos ao contrário.
    return rodar({ purpose: "stage_classifier", binding: null }).then(({ chamadas, resultado }) => {
      expect(chamadas).toHaveLength(1);
      expect(chamadas[0]).toMatchObject({ provider: "anthropic", modelId: "claude-padrao-da-org" });
      expect(resultado.origem).toBe("padrao_da_organizacao");
    });
  });

  it("com binding, o modelo E o provider do painel chegam à fábrica", async () => {
    const { chamadas, resultado } = await rodar({
      purpose: "stage_classifier",
      binding: {
        provider: "openai",
        credential_id: null,
        model_id: "gpt-5-mini",
        base_url: null,
        is_enabled: true,
      },
    });
    expect(chamadas[0]).toMatchObject({ provider: "openai", modelId: "gpt-5-mini" });
    // A chave tem de ser a do provider ESCOLHIDO, não a do padrão da org. É a
    // forma exata do defeito do PR #151: modelo certo, chave do provider
    // errado, e o turno morre com 404 no endpoint de quem não tem o modelo.
    expect(chamadas[0]?.apiKey).toBe("chave-openai");
    expect(resultado.origem).toBe("binding");
  });

  it("o binding vence a variável de ambiente que o call site passou", async () => {
    const { chamadas, resultado } = await rodar({
      purpose: "compaction",
      model: "modelo-da-variavel-de-ambiente",
      binding: {
        provider: "openai",
        credential_id: null,
        model_id: "gpt-5-nano",
        base_url: null,
        is_enabled: true,
      },
    });
    expect(chamadas[0]?.modelId).toBe("gpt-5-nano");
    expect(resultado.origem).toBe("binding");
    expect(resultado.avisos.join(" ")).toContain("modelo-da-variavel-de-ambiente");
  });

  it("binding desligado não é aplicado", async () => {
    const { chamadas } = await rodar({
      purpose: "compaction",
      binding: {
        provider: "openai",
        credential_id: null,
        model_id: "NAO-DEVE-SER-USADO",
        base_url: null,
        is_enabled: false,
      },
    });
    expect(chamadas[0]?.modelId).toBe("claude-padrao-da-org");
  });

  it("cada ponto é resolvido pelo SEU purpose", async () => {
    // O painel promete configuração por ponto. Se o seam consultasse sem
    // filtrar por purpose, o binding de um ponto vazaria para todos os outros
    // — e a promessa central da tela seria falsa.
    const { pool } = poolFalso({
      binding: {
        provider: "openai",
        credential_id: null,
        model_id: "gpt-5-mini",
        base_url: null,
        is_enabled: true,
      },
    });
    const { registry } = registrySpiao();
    await runModelCall(
      pool,
      cfg,
      { tenantId: ORG, purpose: "jailbreak_detect", messages: [{ role: "user", content: "oi" }] },
      { registry },
    );
    const consultaDeBinding = (pool as unknown as { query: ReturnType<typeof vi.fn> }).query.mock.calls.find(
      (c: unknown[]) => String(c[0]).includes("from ai_purpose_bindings"),
    );
    expect(consultaDeBinding, "o seam nem consultou a tabela de bindings").toBeDefined();
    expect(consultaDeBinding?.[1]).toEqual([ORG, "jailbreak_detect"]);
  });
});

describe("quando a tabela de bindings não existe ou não responde", () => {
  /** O erro como o `pg` o entrega: é o código que separa "não existe" de "não respondeu". */
  const TABELA_AUSENTE = Object.assign(new Error('relation "ai_purpose_bindings" does not exist'), { code: "42P01" });

  it("não respondeu: a chamada falha e nada sai, porque o ponto pode ter outro destino", async () => {
    const { pool } = poolFalso({ erroNoBinding: new Error("Connection terminated unexpectedly") });
    const { registry, chamadas } = registrySpiao();
    await expect(
      runModelCall(
        pool,
        cfg,
        { tenantId: ORG, purpose: "compaction", messages: [{ role: "user", content: "oi" }] },
        { registry },
      ),
    ).rejects.toThrow("Connection terminated unexpectedly");
    expect(chamadas).toEqual([]);
  });

  it("a chamada continua, no padrão da organização", async () => {
    // Um clone que não aplicou o baseline não tem a tabela. Derrubar o turno
    // aqui trocaria um problema de configuração por um de disponibilidade: o
    // cliente ficaria sem resposta no WhatsApp por causa de uma tela.
    const { chamadas } = await rodar({ purpose: "compaction", erroNoBinding: TABELA_AUSENTE });
    expect(chamadas[0]?.modelId).toBe("claude-padrao-da-org");
  });

  it("mas AVISA — a falha não pode ser silenciosa", async () => {
    // Sem este aviso, o painel pareceria funcionar (salva, mostra a escolha) e
    // nenhuma chamada de modelo o respeitaria — a forma exata do problema que
    // esta frente veio resolver, recriada por ela.
    const { pool } = poolFalso({ erroNoBinding: TABELA_AUSENTE });
    const { registry } = registrySpiao();
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    await runModelCall(
      pool,
      cfg,
      { tenantId: ORG, purpose: "compaction", messages: [{ role: "user", content: "oi" }] },
      { registry, log: log as never },
    );
    const avisos = log.warn.mock.calls.map((c) => String(c[0]));
    expect(avisos.some((m) => m.includes("binding"))).toBe(true);
  });
});

describe("o custo é atribuído ao ponto certo", () => {
  it("llm_calls grava o purpose e o provider efetivamente usado", async () => {
    const { inserts } = await rodar({
      purpose: "flywheel_judge",
      binding: {
        provider: "openai",
        credential_id: null,
        model_id: "gpt-5-mini",
        base_url: null,
        is_enabled: true,
      },
    });
    expect(inserts).toHaveLength(1);
    const params = inserts[0]!.params;
    // O provider gravado tem de ser o do binding, não o padrão da org — senão
    // a conta do mês atribui o gasto ao provedor errado e o painel de uso
    // conta uma história que não aconteceu.
    expect(params).toContain("flywheel_judge");
    expect(params).toContain("openai");
    expect(params).toContain("gpt-5-mini");
  });
});

/**
 * A RESERVA DE FORMATO DO FECHAMENTO (`fecharOTurno`): depois de duas recusas no
 * modelo do ponto, a 3ª chamada tem de ir ao modelo do AGENTE. Sem a flag, o
 * binding do `checkpoint` venceria de novo e a reserva repetiria o modelo que
 * acabou de errar. A flag só existe para o fechamento: em qualquer outro ponto
 * ela seria uma porta para ignorar em silêncio a escolha do operador.
 */
describe("a reserva de formato do fechamento passa por cima do binding do ponto — e só dele", () => {
  const BINDING_DO_CHECKPOINT: LinhaBinding = {
    provider: "openai",
    credential_id: null,
    model_id: "gpt-5-mini",
    base_url: null,
    is_enabled: true,
  };

  async function fechamento(opts: { purpose?: string; reservaDeFormato?: true; semOverride?: boolean }) {
    const { pool, inserts } = poolFalso({ binding: BINDING_DO_CHECKPOINT });
    const { registry, chamadas } = registrySpiao();
    const chamada = runModelCall(
      pool,
      cfg,
      {
        tenantId: ORG,
        purpose: opts.purpose ?? "checkpoint",
        model: "claude-do-agente",
        ...(opts.semOverride ? {} : { llmOverride: { provider: "anthropic", credentialId: null } }),
        ...(opts.reservaDeFormato ? { reservaDeFormato: opts.reservaDeFormato } : {}),
        messages: [{ role: "user", content: "oi" }],
      },
      { registry },
    );
    return { chamada, chamadas, inserts };
  }

  it("⭐ com a flag, a chamada vai ao modelo e ao provedor do agente, e a linha grava a origem reserva_de_formato", async () => {
    const { chamada, chamadas, inserts } = await fechamento({ reservaDeFormato: true });
    const resultado = await chamada;
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]).toMatchObject({ provider: "anthropic", modelId: "claude-do-agente", apiKey: "chave-anthropic" });
    expect(resultado.origem).toBe("reserva_de_formato");
    expect(resultado.model).toBe("claude-do-agente");
    expect(inserts).toHaveLength(1);
    expect(inserts[0]!.params).toContain("reserva_de_formato");
  });

  it("cerca: sem a flag, o binding do fechamento continua vencendo", async () => {
    const { chamada, chamadas } = await fechamento({});
    const resultado = await chamada;
    expect(chamadas[0]).toMatchObject({ provider: "openai", modelId: "gpt-5-mini" });
    expect(resultado.origem).toBe("binding");
  });

  it("cerca: a flag fora do fechamento LANÇA antes de qualquer chamada ao provedor", async () => {
    const { chamada, chamadas } = await fechamento({ purpose: "stage_classifier", reservaDeFormato: true });
    await expect(chamada).rejects.toThrow("reservaDeFormato só existe para o fechamento do turno");
    expect(chamadas).toHaveLength(0);
  });

  it("cerca: a flag sem o override do agente LANÇA antes de qualquer chamada ao provedor", async () => {
    const { chamada, chamadas } = await fechamento({ reservaDeFormato: true, semOverride: true });
    await expect(chamada).rejects.toThrow("reservaDeFormato só existe para o fechamento do turno");
    expect(chamadas).toHaveLength(0);
  });
});

/**
 * O PONTO COM DESTINO PRÓPRIO, NA RESERVA DE FORMATO: a conversa não vai ao
 * provedor do agente só porque o formato falhou duas vezes. A tentativa fica no
 * endereço, na chave e no modelo que a empresa escolheu para o ponto.
 */
describe("a reserva de formato nunca tira a conversa do destino próprio do ponto", () => {
  const PROPRIO = "https://gw.da-empresa.exemplo/v1";
  const ponto = (extra: Partial<LinhaBinding> = {}): LinhaBinding => ({
    provider: "openai", credential_id: null, model_id: "modelo-do-gateway", base_url: PROPRIO, is_enabled: true, ...extra,
  });
  async function reserva(
    opts: Parameters<typeof poolFalso>[0],
    agente: { provider: string; credentialId: string | null } = { provider: "anthropic", credentialId: null },
  ) {
    const { pool, inserts } = poolFalso(opts);
    const { registry, chamadas } = registrySpiao();
    const resultado = await runModelCall(
      pool,
      cfg,
      {
        tenantId: ORG,
        purpose: "checkpoint",
        model: "claude-do-agente",
        llmOverride: agente,
        reservaDeFormato: true,
        messages: [{ role: "user", content: "oi" }],
      },
      { registry },
    ).catch((erro: unknown) => erro as Error);
    return { resultado, chamadas, inserts };
  }

  it("⭐ openai com endereço próprio: mesmo endereço, chave da empresa e modelo do ponto", async () => {
    const { resultado, chamadas, inserts } = await reserva({ binding: ponto(), credencialOpenai: true });
    expect(chamadas).toEqual([
      { provider: "openai", apiKey: "chave-da-empresa", modelId: "modelo-do-gateway", baseUrl: PROPRIO },
    ]);
    expect(resultado).toMatchObject({ origem: "reserva_de_formato", model: "modelo-do-gateway" });
    expect(inserts[0]!.params).toContain("reserva_de_formato");
  });

  it("sem chave da empresa: a falha é explícita, e nem o agente nem a chave da instalação são usados", async () => {
    const { resultado, chamadas } = await reserva({ binding: ponto() });
    expect(resultado).toBeInstanceOf(Error);
    expect(chamadas).toEqual([]);
  });

  it("openrouter com gateway próprio também fica no gateway", async () => {
    const { resultado, chamadas } = await reserva({ binding: ponto({ provider: "openrouter", model_id: "acme/modelo" }) });
    expect(resultado).toBeInstanceOf(Error);
    expect(chamadas).toEqual([]);
  });

  it.each([true, undefined])("a chave fixa do agente não vai ao endereço do ponto com chave automática (reserva: %s)", async (reservaDeFormato) => {
    const { pool } = poolFalso({ binding: ponto(), credencialOpenai: true, credencialDoAgente: "cred-do-agente" });
    const { registry, chamadas } = registrySpiao();
    await runModelCall(
      pool,
      cfg,
      {
        tenantId: ORG,
        purpose: "checkpoint",
        model: "gpt-do-agente",
        llmOverride: { provider: "openai", credentialId: "cred-do-agente" },
        ...(reservaDeFormato ? { reservaDeFormato } : {}),
        messages: [{ role: "user", content: "oi" }],
      },
      { registry },
    );
    expect(chamadas).toEqual([
      { provider: "openai", apiKey: "chave-da-empresa", modelId: "modelo-do-gateway", baseUrl: PROPRIO },
    ]);
  });

  it("controle: sem destino próprio, a chave do agente continua a servir o ponto do mesmo provedor", async () => {
    const { pool } = poolFalso({ binding: ponto({ base_url: null, model_id: "gpt-5-mini" }), credencialOpenai: true, credencialDoAgente: "cred-do-agente" });
    const { registry, chamadas } = registrySpiao();
    await runModelCall(
      pool,
      cfg,
      {
        tenantId: ORG,
        purpose: "checkpoint",
        model: "gpt-do-agente",
        llmOverride: { provider: "openai", credentialId: "cred-do-agente" },
        messages: [{ role: "user", content: "oi" }],
      },
      { registry },
    );
    expect(chamadas).toMatchObject([{ provider: "openai", apiKey: "chave-do-agente", modelId: "gpt-5-mini" }]);
  });

  it("a credencial escolhida é de outro provedor: a chave não sai", async () => {
    const { resultado, chamadas } = await reserva({
      binding: ponto({ provider: "custom", credential_id: "cred-do-agente" }),
      credencialDoAgente: "cred-do-agente",
    });
    expect(resultado).toBeInstanceOf(Error);
    expect(chamadas).toEqual([]);
  });

  it("personalizado com o endereço na credencial: fica nele", async () => {
    const { chamadas } = await reserva({
      binding: ponto({ provider: "custom", credential_id: "cred-gw", base_url: null }),
      credencialCustom: { id: "cred-gw", base_url: PROPRIO },
    });
    expect(chamadas).toEqual([
      { provider: "custom", apiKey: "chave-do-gateway", modelId: "modelo-do-gateway", baseUrl: PROPRIO },
    ]);
  });

  it("o agente já fala com a mesma credencial personalizada: o modelo dele entra, no mesmo endereço", async () => {
    const { chamadas } = await reserva(
      {
        binding: ponto({ provider: "custom", credential_id: "cred-gw", base_url: null }),
        credencialCustom: { id: "cred-gw", base_url: PROPRIO },
      },
      { provider: "custom", credentialId: "cred-gw" },
    );
    expect(chamadas).toEqual([
      { provider: "custom", apiKey: "chave-do-gateway", modelId: "claude-do-agente", baseUrl: PROPRIO },
    ]);
  });

  it.each(["https://api.openai.com/v1", "https://eu.api.openai.com/v1"])(
    "controle: com o endereço oficial (%s) a tentativa vai ao modelo do agente",
    async (base_url) => {
      const { chamadas } = await reserva({ binding: ponto({ base_url }), credencialOpenai: true });
      expect(chamadas).toMatchObject([{ provider: "anthropic", modelId: "claude-do-agente", apiKey: "chave-anthropic" }]);
      expect(chamadas[0]!.baseUrl).toBeUndefined();
    },
  );

  it("a escolha do ponto não pôde ser lida: nada sai", async () => {
    const { resultado, chamadas } = await reserva({ erroNoBinding: Object.assign(new Error("banco fora"), { code: "57P01" }) });
    expect(resultado).toBeInstanceOf(Error);
    expect(chamadas).toEqual([]);
  });
});

describe.each(pontosDoAssistente)("modelo do assistente em %s", (purpose) => {
  const binding = {
    provider: "openai", credential_id: null, model_id: "gpt-4o-mini", base_url: null, is_enabled: true,
  };

  it("usa a chave do provedor escolhido mesmo sem chave da empresa no provedor padrão", async () => {
    const { chamadas, inserts, resultado } = await rodar({ purpose, binding, credencialOpenai: true });
    expect(chamadas).toEqual([{ provider: "openai", modelId: "gpt-4o-mini", apiKey: "chave-da-empresa" }]);
    expect(resultado.origem).toBe("binding");
    expect(inserts).toHaveLength(1);
    const valores = inserts[0]!.params;
    expect(valores[0]).toBe(ORG);
    expect(valores.slice(4, 9)).toEqual([purpose, "openai", "gpt-4o-mini", 1, 1]);
    expect(valores[11]).toBeCloseTo(0.000075, 8);
  });

  it("registra o consumo sem preço quando ambos os catálogos desconhecem o modelo", async () => {
    const { inserts } = await rodar({
      purpose, binding: { ...binding, model_id: "gpt-sem-preco-de-teste" }, credencialOpenai: true,
    });
    expect(inserts).toHaveLength(1);
    expect(inserts[0]!.params[11]).toBeNull();
  });

  it("recusa antes de chamar o provedor quando só a instalação tem chaves", async () => {
    const { pool, inserts } = poolFalso({ binding });
    const { registry, chamadas } = registrySpiao();
    await expect(runModelCall(pool, cfg, { tenantId: ORG, purpose, messages: [] }, { registry }))
      .rejects.toMatchObject({ name: "llm_not_configured", message: expect.stringContaining("da empresa") });
    expect(chamadas).toEqual([]);
    expect(inserts).toEqual([]);
  });
});
