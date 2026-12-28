/**
 * O PROVEDOR PERSONALIZADO (#1642): endpoint do operador, compatível com OpenAI.
 *
 * Três coisas precisam ser verdadeiras ao mesmo tempo, e é isto que este
 * arquivo mede:
 *
 *  1. A tela OFERECE a opção (está em `PROVEDORES`, com o rótulo da issue) —
 *     e, sendo ela da lista, os testes de par já a cobram no registry, no
 *     seletor do agente e nos pontos de escrita.
 *  2. Sem ENDEREÇO nada é chamado. O provedor não tem endpoint canônico: cair
 *     no da OpenAI seria mandar a chave de um gateway privado para a OpenAI,
 *     silenciosamente. A recusa é medida nos dois caminhos (registry de
 *     produção e ensaio da aba Teste).
 *  3. O teste de CONECTIVIDADE antes de salvar diz o que falta: código certo,
 *     frase certa, e a rede só é consultada quando o endereço tem forma de URL.
 */
import { getEventListeners } from "node:events";

import { generateText } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDefaultRegistry } from "@/lib/agent-engine/edge/llm/providers";
import { buildModel } from "@/lib/ai/runtime/agent";
import { descreverErroDeValidacao } from "@/lib/ai/credenciais/erro-de-validacao";
import { validateCustomKey, validateProviderKey } from "@/lib/ai/provider-validators";
import { IDS_COM_CHAVE, PROVEDORES, PROVEDOR_POR_ID } from "@/lib/ai/pontos/provedores";
import { fetchParaDestinoDaOrganizacao } from "@/lib/automation/destinos-internos-autorizados";

// O DNS é controlado aqui: a régua de destino resolve o nome antes de a chave
// sair, e o teste não pode depender da rede de quem roda. Nome fora do mapa
// resolve para um IP público; os do mapa imitam um serviço do compose e um
// nome público que passou a apontar para dentro.
const dns = vi.hoisted(() => ({
  mapa: { db: "172.18.0.5", "virou-interno.exemplo": "10.0.0.7" } as Record<string, string>,
}));
vi.mock("node:dns/promises", () => {
  const lookup = vi.fn(async (nome: string) => [{ address: dns.mapa[nome] ?? "93.184.216.34", family: 4 }]);
  return { lookup, default: { lookup } };
});

// O transporte preso ao endereço conferido é medido contra servidores reais em
// `outbound-fetch.test.ts`. Aqui ele entrega ao `fetch` dublado de cada teste.
const saida = vi.hoisted(() => ({ enderecos: [] as unknown[] }));
vi.mock("@/lib/automation/outbound-fetch", () => ({
  CodificacaoNaoSuportadaError: class extends Error {},
  fetchNoEnderecoConferido: (url: string, init: RequestInit, enderecos: unknown) => {
    saida.enderecos.push(enderecos);
    return fetch(url, init);
  },
}));

const registry = createDefaultRegistry();
const ENDERECO = "https://gateway.exemplo/v1";

describe("a opção existe e é executável", () => {
  it("está na lista de quem tem chave, com o rótulo da issue", () => {
    expect(IDS_COM_CHAVE).toContain("custom");
    expect(PROVEDOR_POR_ID.get("custom")?.rotulo).toBe(
      "Provedor personalizado (compatível com OpenAI)",
    );
  });

  it("se declara compatível com endpoint próprio (é o que habilita o campo)", () => {
    const custom = PROVEDORES.find((p) => p.id === "custom");
    expect(custom?.aceitaEndpointProprio).toBe(true);
    // E aponta para documentação de verdade — o link "Onde pegar a chave" do
    // diálogo usa este campo, e ele não pode virar 404.
    expect(custom?.ondePegarAChave).toMatch(/^https:\/\//);
  });

  it("no registry: SEM endereço a chamada é recusada, COM endereço vira modelo", () => {
    expect(() => registry.custom!("chave", "gpt-x")).toThrow(/custom_provider_sem_base_url/);
    expect(registry.custom!("chave", "gpt-x", ENDERECO)).toBeDefined();
  });

  it("no ensaio (aba Teste), a mesma recusa — ensaio e produção concordam", () => {
    expect(() => buildModel("custom", "chave", "gpt-x")).toThrow(/custom_provider_sem_base_url/);
    expect(buildModel("custom", "chave", "gpt-x", ENDERECO)).toBeDefined();
  });
});

describe("o teste de conectividade antes de salvar", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sem base_url o código DIZ o que falta, sem consultar a rede", async () => {
    const espiao = vi.fn();
    vi.stubGlobal("fetch", espiao);

    expect(await validateProviderKey("custom", "sk-x")).toEqual({
      ok: false,
      error: "base_url_ausente",
    });
    expect(await validateCustomKey("sk-x", "   ")).toEqual({
      ok: false,
      error: "base_url_ausente",
    });
    expect(espiao).not.toHaveBeenCalled();
  });

  it("endereço fora de http(s) é recusado antes da rede também", async () => {
    const espiao = vi.fn();
    vi.stubGlobal("fetch", espiao);

    expect(await validateCustomKey("sk-x", "ftp://gw.exemplo")).toEqual({
      ok: false,
      error: "base_url_invalida",
    });
    expect(espiao).not.toHaveBeenCalled();
  });

  it("URL certa: barra final sai e a chamada é GET {base}/models com a chave", async () => {
    const espiao = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: "gpt-x" }, { id: "" }] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", espiao);

    const r = await validateCustomKey("sk-certa", "https://gw.exemplo/v1/");
    expect(r).toEqual({ ok: true, models: ["gpt-x"] });

    const [url, init] = espiao.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://gw.exemplo/v1/models");
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-certa");
  });

  it("chave recusada pelo endpoint → auth_failed_401 (a frase já existe)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 401 })));
    expect(await validateCustomKey("sk-errada", ENDERECO)).toEqual({
      ok: false,
      error: "auth_failed_401",
    });
  });

  it("sem /models → o erro aponta a BASE URL, e não a chave", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 404 })));
    const r = await validateCustomKey("sk-x", ENDERECO);
    expect(r).toEqual({ ok: false, error: "provider_status_404" });
    if (r.ok) throw new Error("esperava a falha do /models para descrever o erro");

    const descrito = descreverErroDeValidacao(r.error, "custom");
    expect(descrito.generico).toBe(false);
    expect(descrito.chaveErrada).toBe(false);
    expect(descrito.frase).toMatch(/base URL/);
  });

  it("endereço ausente também vira frase legível no cartão", () => {
    const descrito = descreverErroDeValidacao("base_url_ausente", "custom");
    expect(descrito.generico).toBe(false);
    expect(descrito.frase).toMatch(/base URL/);
  });
});

/**
 * A URL é escolhida pelo admin de UMA empresa e quem chama é o SERVIDOR. Sem a
 * régua de destino (`motivoDaRecusaDeDestino(…, "organizacao")`, decisão 22-d),
 * numa instalação com várias empresas uma delas sondaria a rede interna
 * (loopback, metadados de nuvem, serviços do compose) pelo teste de conexão e
 * pelo turno do agente, e mandaria a chave para lá.
 */
describe("o endereço da empresa não alcança a rede interna do servidor", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([
    ["loopback", "http://127.0.0.1:4000/v1"],
    ["localhost", "http://localhost/v1"],
    ["metadados de nuvem", "http://169.254.169.254/latest"],
    ["rede privada", "http://10.0.0.5/v1"],
    ["serviço do compose (nome que resolve para IP privado)", "http://db:5432"],
    ["nome público que passou a apontar para dentro", "https://virou-interno.exemplo/v1"],
    ["literal IPv6", "http://[::1]:4000/v1"],
  ])("teste de conexão recusa %s SEM chamar a rede", async (_rotulo, endereco) => {
    const espiao = vi.fn();
    vi.stubGlobal("fetch", espiao);

    const r = await validateCustomKey("sk-x", endereco);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/^unsafe_url:/);
    expect(espiao, "a chave saiu para a rede interna").not.toHaveBeenCalled();
    const descrito = descreverErroDeValidacao(r.error, "custom");
    expect(descrito.generico).toBe(false);
    expect(descrito.chaveErrada).toBe(false);
  });

  it("em produção, http:// é recusado", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const espiao = vi.fn();
    vi.stubGlobal("fetch", espiao);

    expect(await validateCustomKey("sk-x", "http://gw.exemplo/v1")).toEqual({
      ok: false,
      error: "unsafe_url:https_required",
    });
    expect(espiao).not.toHaveBeenCalled();
  });

  it("redirect não é seguido: um 302 vira recusa, com uma só chamada", async () => {
    const espiao = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } }));
    vi.stubGlobal("fetch", espiao);

    expect(await validateCustomKey("sk-x", ENDERECO)).toEqual({
      ok: false,
      error: "unsafe_url:redirect_not_followed",
    });
    expect(espiao).toHaveBeenCalledTimes(1);
  });

  it("DNS que muda depois da conferência não leva a chave para dentro: liga ao endereço conferido", async () => {
    const { lookup } = await import("node:dns/promises");
    const resolver = vi.mocked(lookup) as unknown as ReturnType<typeof vi.fn>;
    resolver.mockClear();
    saida.enderecos = [];
    vi.stubGlobal("fetch", vi.fn(async () => {
      dns.mapa["muda.exemplo"] = "10.0.0.7";
      return Response.json({ data: [] });
    }));
    expect(await validateCustomKey("sk-x", "https://muda.exemplo/v1")).toEqual({ ok: true, models: [] });
    expect(saida.enderecos).toEqual([[{ address: "93.184.216.34", family: 4 }]]);
    expect(resolver).toHaveBeenCalledTimes(1);
    expect((await validateCustomKey("sk-x", "https://muda.exemplo/v1")).ok).toBe(false);
  });

  it("o prazo também corta a resolução do nome", async () => {
    const { lookup } = await import("node:dns/promises");
    (vi.mocked(lookup) as unknown as ReturnType<typeof vi.fn>).mockReturnValueOnce(new Promise(() => undefined));
    const ctrl = new AbortController();
    const motivo = new Error("prazo");
    const pedido = fetchParaDestinoDaOrganizacao()("https://lento.exemplo/v1", { signal: ctrl.signal });
    ctrl.abort(motivo);
    await expect(pedido).rejects.toBe(motivo);
  });

  it.each(["https://pessoa:segredo@gateway.exemplo/v1", "https://pessoa@gateway.exemplo/v1", "https://:segredo@gateway.exemplo/v1"])(
    "endereço com credencial embutida é recusado sem sair pedido: %s",
    async (endereco) => {
      const dublado = vi.fn();
      vi.stubGlobal("fetch", dublado);
      expect(await validateCustomKey("sk-x", endereco)).toEqual({ ok: false, error: "unsafe_url:credentials" });
      expect(dublado).not.toHaveBeenCalled();
    },
  );

  it("porta que o `fetch` recusa (correio, SSH) é recusada sem sair pedido; outra porta passa", async () => {
    const dublado = vi.fn().mockResolvedValue(new Response('{"data":[]}'));
    vi.stubGlobal("fetch", dublado);
    for (const porta of ["22", "25", "6667", "0", "000"]) {
      expect(await validateCustomKey("sk-x", `https://gateway.exemplo:${porta}/v1`)).toEqual({
        ok: false,
        error: "unsafe_url:port",
      });
    }
    expect(dublado).not.toHaveBeenCalled();
    for (const porta of ["", ":", ":443", ":8443"]) {
      dublado.mockResolvedValue(new Response('{"data":[]}'));
      expect(await validateCustomKey("sk-x", `https://gateway.exemplo${porta}/v1`)).toEqual({ ok: true, models: [] });
    }
  });

  it("chamada já cancelada não resolve o nome nem deixa ouvintes no sinal", async () => {
    const { lookup } = await import("node:dns/promises");
    vi.mocked(lookup).mockClear();
    const motivo = new Error("já desistiu");
    const sinal = AbortSignal.abort(motivo);
    await expect(fetchParaDestinoDaOrganizacao()("https://lento.exemplo/v1", { signal: sinal })).rejects.toBe(motivo);
    expect(lookup).not.toHaveBeenCalled();
    expect(getEventListeners(sinal, "abort")).toHaveLength(0);
  });

  it("catálogo com marca de ordem de bytes (BOM) continua a ser lido", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('\uFEFF{"data":[{"id":"gpt-x"}]}')));
    expect(await validateCustomKey("sk-x", ENDERECO)).toEqual({ ok: true, models: ["gpt-x"] });
  });

  it("falha de rede e catálogo gigante são recusados com o código certo", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));
    expect(await validateCustomKey("sk-x", ENDERECO)).toEqual({ ok: false, error: "TypeError" });

    let lidos = 0;
    const semFim = new ReadableStream({
      pull(c) {
        lidos += 1;
        c.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(semFim)));
    expect((await validateCustomKey("sk-x", ENDERECO)).ok).toBe(false);
    expect(lidos).toBeLessThan(15);
  });

  it("no turno do agente, cada chamada passa pela régua: interno é recusado, público segue sem redirect", async () => {
    const interno = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", interno);
    const guardado = fetchParaDestinoDaOrganizacao();

    await expect(guardado("http://db/v1/chat/completions", { method: "POST" })).rejects.toThrow(
      "unsafe_url:private_ip",
    );
    expect(interno).not.toHaveBeenCalled();

    await guardado("https://gw.exemplo/v1/chat/completions", { method: "POST" });
    expect(interno).toHaveBeenCalledTimes(1);

    interno.mockResolvedValueOnce(new Response(null, { status: 307, headers: { location: "http://10.0.0.1/" } }));
    await expect(guardado("https://gw.exemplo/v1/chat/completions", { method: "POST" })).rejects.toThrow(
      "unsafe_url:redirect_not_followed",
    );
  });

  it.each([
    ["registry do turno", () => registry.custom!("sk-x", "gpt-x", "http://127.0.0.1:4000/v1")],
    ["ensaio da aba Teste", () => buildModel("custom", "sk-x", "gpt-x", "http://127.0.0.1:4000/v1")],
  ])("o modelo do provedor personalizado usa a régua (%s)", async (_rotulo, montar) => {
    const espiao = vi.fn();
    vi.stubGlobal("fetch", espiao);

    await expect(generateText({ model: montar(), prompt: "oi", maxRetries: 0 })).rejects.toThrow(
      /unsafe_url:private_host/,
    );
    expect(espiao, "a chamada do modelo saiu para loopback").not.toHaveBeenCalled();
  });
});
