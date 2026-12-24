/**
 * #5525 — CR do mantenedor, item 3: o caminho novo de retenção não tinha teste.
 *
 * O que falta cobrir, nas palavras dele: "promessa vetada, depois a tool, depois
 * o corpo retido entregue antes da passagem. E também o caso em que a tool não
 * vem e nada sai."
 *
 * ## Por que a prova é dividida assim
 *
 * O `execute` de `request_human_handoff` mora dentro de `runAgentTurn` — a função
 * monolítica que o repo já documentou como sem seam de teste (`case-guardrail`,
 * `handoff-por-orcamento`). A retenção em si saiu para
 * `lib/agent-engine/agent/aviso-de-passagem-pendente.ts`, então:
 *
 *   1. o ESTADO e a DECISÃO são provados de verdade, contra o gate de verdade
 *      (`runBeforeSend` com o veto real da frase da issue);
 *   2. a FIAÇÃO no turno é medida ONDE ELA MORA — na árvore de
 *      `inbound-turn.ts` —, com controle negativo: consumo único, na despedida que
 *      o `execute` da tool chama ANTES de `applyRequestHumanHandoff` (que é quem arma
 *      o `force_human` via `stopGate`).
 *
 * ## E a outra metade do caminho novo
 *
 * `parada-apos-envio.ts` ganhou um ramo: a promessa VETADA segura o laço para o
 * modelo ainda poder chamar a tool. Ele não tinha teste nenhum — o que se mede
 * aqui é o par que discrimina: com o veto, o laço NÃO para (mesmo com envio
 * aceito e neutro depois); sem o veto, o mesmo turno para.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type pg from "pg";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import {
  CODIGO_DA_PROMESSA_RETIDA,
  consultouDepois,
  criarRascunhos,
  numerosDiferentes,
} from "@/lib/agent-engine/agent/aviso-de-passagem-pendente";
import { criarParadaAposEnvioFinal } from "@/lib/agent-engine/agent/parada-apos-envio";
import {
  casePromiseGate,
  runBeforeSend,
  type RunBeforeSendArgs,
} from "@/lib/agent-engine/guardrails/before-send";

const RAIZ = process.cwd();
const INBOUND = "lib/agent-engine/agent/inbound-turn.ts";

/** A frase literal da #5525 — a mesma do outro arquivo, e a que o gate veta. */
const FRASE_DA_ISSUE = "Vou passar seu pedido para atendimento humano, que vai avaliar a sua situacao.";

function poolFalso(): pg.Pool {
  const client = { query: vi.fn(async () => ({ rows: [] as unknown[] })), release: vi.fn() };
  const pool = { connect: vi.fn(async () => client), query: vi.fn(async () => ({ rows: [] as unknown[] })) };
  return pool as unknown as pg.Pool;
}

function argsDoTurno(extras: Partial<RunBeforeSendArgs> = {}): RunBeforeSendArgs {
  return {
    pool: poolFalso(),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    tenantId: "00000000-0000-4000-8000-000000000001",
    leadId: "00000000-0000-4000-8000-000000000002",
    jobId: "00000000-0000-4000-8000-000000000003",
    channelSessionId: "00000000-0000-4000-8000-000000000004",
    body: FRASE_DA_ISSUE,
    optedOutThisTurn: false,
    crmDailyLimit: null,
    now: new Date("2026-12-09T12:00:00.000Z"),
    rng: () => 0,
    sleep: async () => {},
    gates: [casePromiseGate],
    send: async () => ({ kind: "sent", idempotencyKey: "k", messageId: "m" }),
    // O turno de inbound informa os dois campos: casos desligados e a passagem
    // ainda não feita (o modelo está tentando falar ANTES da tool).
    casesEnabled: false,
    handoffFeitoNesteTurno: false,
    enforceInternalVocabulary: true,
    ...extras,
  } as RunBeforeSendArgs;
}

describe("#5525 item 3 — retenção da promessa de passagem", () => {
  const rascunho = (corpo: string, passo: number) => ({ corpo, passo, chamada: `c${passo}`, enviar: async () => corpo });
  const corpos = (rs: readonly { corpo: string }[]) => rs.map((r) => r.corpo);
  const RESPOSTA = "O plano anual custa 100 euros. Vou chamar o gerente.";

  it.each([
    ["Nossa equipe te responde hoje sobre a fatura.", true, true],
    ["Nossa equipe te responde hoje sobre a fatura.", false, false],
    ["Eu volto a falar com você amanhã.", true, false],
  ])("a return with nothing scheduled, %s, the tool in the turn (%s): the refusal says that it was kept (%s)", async (body, handoffDisponivel, guardada) => {
    const veto = await runBeforeSend(argsDoTurno({ body, handoffDisponivel, followup: { disponivel: true, agendadoNesteTurno: false } }));
    expect(veto).toMatchObject({ status: "vetoed", code: "followup_promise_without_followup" });
    expect(JSON.stringify(veto).includes("esta mensagem ficou guardada")).toBe(guardada);
  });

  it.each([true, false])("a promise of a person, the tool in the turn (%s): the refusal names it only there", async (handoffDisponivel) => {
    const veto = await runBeforeSend(argsDoTurno({ handoffDisponivel }));
    expect(veto).toMatchObject({ status: "vetoed", code: CODIGO_DA_PROMESSA_RETIDA });
    expect(JSON.stringify(veto).includes("request_human_handoff")).toBe(handoffDisponivel);
  });

  it("(a) promessa vetada → mensagem retida → a tool vem → ela sai inteira, uma vez", async () => {
    const rascunhos = criarRascunhos();
    const veto = await runBeforeSend(argsDoTurno());
    expect(veto.status).toBe("vetoed");
    expect(veto.status === "vetoed" ? veto.code : null).toBe(CODIGO_DA_PROMESSA_RETIDA);

    expect(rascunhos.guardar(CODIGO_DA_PROMESSA_RETIDA, rascunho(FRASE_DA_ISSUE, 1))).toBe(true);
    // The person was called: the same message is true now, and passes.
    expect((await runBeforeSend(argsDoTurno({ handoffFeitoNesteTurno: true }))).status).toBe("sent");
    expect(corpos(rascunhos.tirar())).toEqual([FRASE_DA_ISSUE]);
    expect(rascunhos.tirar()).toEqual([]);
  });

  it("(b) sem a tool, nada sai — e a retenção não tem despejo próprio", async () => {
    // Nada consome: a mensagem segue guardada e o turno acaba com ela — não existe
    // `flush`, timer nem callback de envio neste módulo (a superfície é fechada).
    const superficie = Object.keys(await import("@/lib/agent-engine/agent/aviso-de-passagem-pendente")).sort();
    expect(superficie).toEqual(["CODIGO_DA_PROMESSA_RETIDA", "consultouDepois", "criarRascunhos", "numerosDiferentes"].sort());
  });

  it("two of them leave in order; the same one written again counts once", () => {
    const rascunhos = criarRascunhos();
    for (const [i, corpo] of [RESPOSTA, "A entrega é à terça-feira. Vou chamar o gerente.", RESPOSTA].entries())
      rascunhos.guardar("case_promise_without_case", rascunho(corpo, i));
    expect(corpos(rascunhos.tirar())).toEqual(["A entrega é à terça-feira. Vou chamar o gerente.", RESPOSTA]);
  });

  it("only the ones asked for are taken, and the others stay", () => {
    const rascunhos = criarRascunhos();
    rascunhos.guardar(CODIGO_DA_PROMESSA_RETIDA, rascunho(RESPOSTA, 1));
    rascunhos.guardar(CODIGO_DA_PROMESSA_RETIDA, rascunho(FRASE_DA_ISSUE, 2));
    expect(corpos(rascunhos.tirar((r) => r.passo === 2))).toEqual([FRASE_DA_ISSUE]);
    expect(corpos(rascunhos.tirar())).toEqual([RESPOSTA]);
  });

  it("a message that left takes the place of the earlier ones and gives them back, unless it only asks to wait", () => {
    for (const [saiu, sobra] of [
      ["Corrigindo: são 100 euros. Vou verificar o prazo.", [RESPOSTA]],
      ["Um momento, por favor.", []],
    ] as const) {
      const rascunhos = criarRascunhos();
      rascunhos.guardar(CODIGO_DA_PROMESSA_RETIDA, rascunho(RESPOSTA, 1));
      expect(corpos(rascunhos.saiu(saiu, 2))).toEqual(sobra);
      expect(rascunhos.ha()).toBe(sobra.length === 0);
    }
    const mesmoPasso = criarRascunhos();
    mesmoPasso.guardar(CODIGO_DA_PROMESSA_RETIDA, rascunho(RESPOSTA, 1));
    expect(mesmoPasso.saiu("A entrega é à terça-feira.", 1)).toEqual([]);
    expect(corpos(mesmoPasso.tirar()), "written together: neither corrects the other").toEqual([RESPOSTA]);
  });

  it("kept only for its declaration, it gives way to the next attempt, and is given back", () => {
    const rascunhos = criarRascunhos();
    rascunhos.guardar("falta_declarar", rascunho(RESPOSTA, 1));
    expect(rascunhos.tentou(1)).toEqual([]);
    expect(rascunhos.ha()).toBe(true);
    expect(corpos(rascunhos.tentou(2))).toEqual([RESPOSTA]);
    expect(rascunhos.ha()).toBe(false);

    rascunhos.guardar("falta_declarar", rascunho(RESPOSTA, 3));
    rascunhos.guardar(CODIGO_DA_PROMESSA_RETIDA, rascunho(FRASE_DA_ISSUE, 3));
    expect(rascunhos.tirarPorDeclarar()?.corpo).toBe(RESPOSTA);
    expect(rascunhos.tirarPorDeclarar()).toBeNull();
    expect(corpos(rascunhos.tirar())).toEqual([FRASE_DA_ISSUE]);
  });

  it.each([
    ["Custa 90 euros.", "Corrigindo: são 100 euros.", true],
    ["Custa R$ 1.250.", "Custa R$ 1.350.", true],
    ["Custa 100 euros.", "Custa 100 euros e o seu desconto de 50% está garantido.", false],
    ["Custa 100 euros.", "Custa 100,00 euros.", false],
    ["Custa 100 euros.", "Vou chamar alguém da equipe.", false],
    ["Aceitamos cartão.", "São 100 euros.", false],
  ])("a number in each that the other does not say: %s / %s", (a, b, esperado) => {
    expect([numerosDiferentes(a, b), numerosDiferentes(b, a)]).toEqual([esperado, esperado]);
  });

  it("whether something was looked up after it is read from the calls", () => {
    const chamouA = (toolName: string, ...ids: string[]) => ({ role: "assistant" as const, content: ids.map((toolCallId) => ({ type: "tool-call" as const, toolCallId, toolName, input: {} })) });
    const chamou = (...ids: string[]) => chamouA("search_knowledge", ...ids);
    const disse = { role: "assistant" as const, content: [{ type: "text" as const, text: "ok" }] };
    expect(consultouDepois([chamou("c0"), chamou("c1", "c2"), disse], "c1")).toBe(false);
    expect(consultouDepois([chamou("c1"), chamou("c2"), disse], "c1")).toBe(true);
    expect(consultouDepois([chamou("c2")], "c1")).toBe(false);
    // Taking a note changes nothing in what was written.
    for (const nota of ["update_lead_state", "save_lead_note", "schedule_followup", "crm_move_lead_stage", "crm_update_task", "send_message"])
      expect(consultouDepois([chamou("c1"), chamouA(nota, "c2")], "c1"), nota).toBe(false);
    for (const leitura of ["get_lead_context", "ler_documento", "read_skill_reference", "crm_search_products", "crm_list_contact_orders", "crm_find_and_book_appointment", "crm_query_external_data", "crm_feegow_consultar_vagas", "crm_amigo_doctors_available", "crm_amigo_calendar", "a_tool_to_come"])
      expect(consultouDepois([chamou("c1"), chamouA(leitura, "c2")], "c1"), leitura).toBe(true);
  });

  it("veto de OUTRA família não retém nem apaga o que já estava retido, e corpo vazio não vira retenção", () => {
    const rascunhos = criarRascunhos();
    expect(rascunhos.guardar("followup_promise_without_followup", rascunho("x", 1))).toBe(false);
    expect(rascunhos.guardar(CODIGO_DA_PROMESSA_RETIDA, rascunho("   ", 1))).toBe(false);
    expect(rascunhos.ha()).toBe(false);
    rascunhos.guardar(CODIGO_DA_PROMESSA_RETIDA, rascunho(FRASE_DA_ISSUE, 1));
    for (const outra of ["concessao_sem_lastro", "teto_de_respostas", "messaging_window", "duplicate_suppressed"])
      expect(rascunhos.guardar(outra, rascunho("Seu desconto está garantido.", 2))).toBe(false);
    expect(corpos(rascunhos.tirar())).toEqual([FRASE_DA_ISSUE]);
  });
});

/**
 * A FIAÇÃO — medida na árvore, porque o `execute` não é alcançável por unidade.
 */
function fonte(relativo: string): ts.SourceFile {
  const caminho = join(RAIZ, relativo);
  return ts.createSourceFile(caminho, readFileSync(caminho, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function posicoes(arvore: ts.SourceFile, texto: string): number[] {
  const achadas: number[] = [];
  const visitar = (no: ts.Node): void => {
    if (ts.isCallExpression(no) && no.expression.getText(arvore) === texto) achadas.push(no.getStart(arvore));
    ts.forEachChild(no, visitar);
  };
  visitar(arvore);
  return achadas;
}

describe("#5525 item 3 — a fiação no turno", () => {
  it("one goodbye reads what was held back, whoever calls the person, and BEFORE applyRequestHumanHandoff", () => {
    const arvore = fonte(INBOUND);
    const texto = readFileSync(join(RAIZ, INBOUND), "utf8");
    // Consumo ÚNICO: um segundo ponto de leitura seria um segundo caminho de envio para o mesmo texto.
    const daDespedida = texto.slice(texto.indexOf("  const despedir = async ("));
    const corpoDaDespedida = daDespedida.slice(0, daDespedida.indexOf("\n  };\n"));
    expect(corpoDaDespedida.match(/rascunhos\.tirar\(/g)?.length).toBeGreaterThan(0);
    expect(posicoes(arvore, "rascunhos.tirar")).toHaveLength(corpoDaDespedida.match(/rascunhos\.tirar\(/g)!.length);
    expect(posicoes(arvore, "rascunho.enviar")).toHaveLength(1);

    const inicioDaTool = texto.indexOf("AGENT_TOOL_DEFS.request_human_handoff,");
    const handoff = texto.indexOf("applyRequestHumanHandoff(", inicioDaTool);
    expect(inicioDaTool).toBeGreaterThan(0);
    expect(handoff).toBeGreaterThan(inicioDaTool);
    // `applyRequestHumanHandoff` é quem grava `force_human`, e o `stopGate` cala todo envio depois disso.
    const usos = posicoes(arvore, "despedir");
    expect(usos.filter((u) => u > inicioDaTool && u < handoff)).toHaveLength(1);
    // The others: prices that belong to the team, and the door for the closing and the escorts.
    expect(usos).toHaveLength(3);
    expect(posicoes(arvore, "input.tracoDoTurno?.resposta?.despedir")).toHaveLength(1);
    expect(posicoes(arvore, "resposta.despedir")).toHaveLength(1);
  });
});

/**
 * `parada-apos-envio.ts` — o ramo #5525, sem teste até aqui.
 */
interface Chamada {
  toolName: string;
  input: Record<string, unknown>;
  output?: unknown;
}

function passo(chamadas: Chamada[]) {
  return {
    toolCalls: chamadas.map((c, i) => ({ toolCallId: `c${i}`, toolName: c.toolName, input: c.input })),
    toolResults: chamadas
      .filter((c) => "output" in c)
      .map((c, i) => ({ toolCallId: `c${i}`, toolName: c.toolName, input: c.input, output: c.output })),
  };
}

const NEUTRO = "Funcionamos de segunda a sexta, das 9h às 18h.";
const ENVIADA = { ok: true, status: "enviada", message_id: "m1" };
const VETADA_PELA_PASSAGEM = {
  ok: false,
  error: { code: "handoff_promise_without_handoff", message: "chame request_human_handoff" },
};

const envioVetado = (body: string, output: unknown) => ({
  toolName: "send_message",
  input: { body },
  output,
});
const envioFinal = (body: string) => ({
  toolName: "send_message",
  input: { body, encerra_turno: true },
  output: ENVIADA,
});

function para(passos: ReturnType<typeof passo>[], casoAberto = false): boolean {
  const parada = criarParadaAposEnvioFinal({
    handoffKeywords: [],
    casoAbertoNesteTurno: () => casoAberto,
    retornoAgendadoNesteTurno: () => false,
  });
  return parada({ steps: passos as never }) as boolean;
}

describe("#5525 item 3 — parada-apos-envio: a promessa vetada segura o laço", () => {
  it("NÃO para: promessa de passagem vetada no passo 1, envio neutro aceito e marcado no passo 2", () => {
    const passos = [
      passo([envioVetado(FRASE_DA_ISSUE, VETADA_PELA_PASSAGEM)]),
      passo([envioFinal(NEUTRO)]),
    ];
    // Sem este ramo o turno pararia aqui: o veto não é envio (`ok:false`), então
    // a trava não veria promessa nenhuma — e o modelo nunca chegaria ao passo em
    // que chama a tool, deixando o cliente com a promessa retida e sem passagem.
    expect(para(passos)).toBe(false);
  });

  it("o mesmo turno PARA quando o veto é de outra família (controle negativo do ramo)", () => {
    const outros = {
      ok: false,
      error: { code: "spinning", message: "repetido" },
    };
    const passos = [passo([envioVetado("Oi de novo", outros)]), passo([envioFinal(NEUTRO)])];
    expect(para(passos)).toBe(true);
  });

  it("depois da passagem, o veto antigo não segura mais o laço", () => {
    const handoffOk = {
      toolName: "request_human_handoff",
      input: {},
      output: { ok: true, status: "handed_off" },
    };
    const passos = [
      passo([envioVetado(FRASE_DA_ISSUE, VETADA_PELA_PASSAGEM)]),
      passo([handoffOk]),
      passo([envioFinal(NEUTRO)]),
    ];
    // `humanoAcionado` desliga o ramo: a promessa tem a ação que a cumpre.
    expect(para(passos)).toBe(true);
  });
});
