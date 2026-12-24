/**
 * #5530 — a fala retida do modelo NÃO fura o teto anti-banimento de respostas por conversa.
 *
 * ## O que este teste protege
 *
 * O teto (#4590, `tetoDeRespostasGate`) limita a N as respostas automáticas de uma
 * conversa numa janela. Ele só vale onde é ARMADO: `RunBeforeSendArgs.tetoDeRespostas`.
 * O `send_message` do turno de resposta arma. O #5530 passou a mandar, com a passagem, a
 * mensagem que o `casePromiseGate` reteve, e ela saía por uma cadeia que não armava: N+1.
 *
 * Now a message that was held back is sent by calling `send_message` again, so the limit is
 * the same by construction. What is measured here: refused at N, sent below it, and that the
 * turn has no other road for it. The text of the handover call itself takes the place of the
 * notice, one message for one, and the notice is outside the limit (#5938).
 *
 * ## O limite desta prova (declarado)
 *
 * O COMPORTAMENTO é medido pelas peças reais que o turno encadeia (`runBeforeSend` com o
 * gate real do teto e o `casePromiseGate` real, a retenção real); a FIAÇÃO no turno é medida
 * no texto de `inbound-turn.ts`. The turn itself, with a database, is in
 * `tests/invariants/efeitos-do-fim-do-turno.test.ts` ("nothing can leave, for a reason…").
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as BeforeSend from "@/lib/agent-engine/guardrails/before-send";

vi.mock("@/lib/agent-engine/guardrails/before-send", async (original) => {
  const real = await original<typeof BeforeSend>();
  const { tetoDeRespostasGate } = await import("@/lib/agent-engine/agent/teto-de-respostas");
  return {
    ...real,
    // Recorte da cadeia aos dois gates que decidem este cenário. Os de ritmo, janela
    // e LGPD precisam de banco de verdade e não mudam a contagem.
    runBeforeSend: (args: Parameters<typeof real.runBeforeSend>[0]) =>
      real.runBeforeSend({
        ...args,
        rng: () => 0,
        sleep: async () => {},
        gates: [tetoDeRespostasGate, real.casePromiseGate],
      }),
  };
});

import { criarRascunhos } from "@/lib/agent-engine/agent/aviso-de-passagem-pendente";
import { runBeforeSend, type RunBeforeSendArgs } from "@/lib/agent-engine/guardrails/before-send";

const N = 3;
const AGORA = new Date("2026-12-09T15:00:00.000Z");
const ids = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  leadId: "00000000-0000-4000-8000-000000000002",
  conversationId: "00000000-0000-4000-8000-000000000003",
  channelSessionId: "00000000-0000-4000-8000-000000000004",
  jobId: "00000000-0000-4000-8000-000000000005",
};
const TETO = { conversationId: ids.conversationId, porConversa: N, janelaMinutos: 60 };
const PROMESSA = "Vou passar seu pedido para atendimento humano, que vai avaliar a sua situacao.";
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;

/**
 * A conversa: cada envio que chega ao canal vira uma linha `sent_via = 'ai'`, que é
 * exatamente o que `contarRespostasAutomaticas` conta sob o lock do número.
 */
function conversa(jaNaJanela: number) {
  const recebidas: string[] = [];
  const consulta = vi.fn(async (sql: string) =>
    sql.includes("as na_janela")
      ? { rows: [{ na_janela: jaNaJanela + recebidas.length, mais_antiga: new Date(AGORA.getTime() - 600_000) }] }
      : { rows: [] as unknown[] },
  );
  const client = { query: consulta, release: vi.fn() };
  const pool = { connect: vi.fn(async () => client), query: consulta } as never;
  const entregar = async (body: string) => {
    recebidas.push(body);
    return { kind: "sent" as const, idempotencyKey: `k${recebidas.length}`, messageId: `m${recebidas.length}` };
  };
  return { pool, recebidas, total: () => jaNaJanela + recebidas.length, entregar };
}

/** O `send_message` do turno de resposta: teto ARMADO, casos desligados. `passou`: a person was called. */
function sendMessage(c: ReturnType<typeof conversa>, body: string, passou = false) {
  return runBeforeSend({
    pool: c.pool,
    log,
    tenantId: ids.tenantId,
    leadId: ids.leadId,
    jobId: ids.jobId,
    channelSessionId: ids.channelSessionId,
    body,
    optedOutThisTurn: false,
    resposta: true,
    tetoDeRespostas: TETO,
    casesEnabled: false,
    handoffFeitoNesteTurno: passou,
    enforceInternalVocabulary: true,
    crmDailyLimit: null,
    now: AGORA,
    send: (b: string) => c.entregar(b),
  } as RunBeforeSendArgs);
}

/** Each is refused and kept; then a person is called, and they are tried again, in order. */
async function reterEPassar(c: ReturnType<typeof conversa>, ...corpos: string[]) {
  const rascunhos = criarRascunhos();
  for (const [passo, corpo] of corpos.entries()) {
    const veto = await sendMessage(c, corpo);
    const codigo = veto.status === "vetoed" ? veto.code : veto.status;
    expect(codigo).toBe("handoff_promise_without_handoff");
    expect(rascunhos.guardar(codigo, { corpo, passo, chamada: `c${passo}`, enviar: () => sendMessage(c, corpo, true) })).toBe(true);
  }
  const desfechos: string[] = [];
  for (const rascunho of rascunhos.tirar()) {
    const d = (await rascunho.enviar()) as Awaited<ReturnType<typeof sendMessage>>;
    desfechos.push(d.status === "vetoed" ? d.code : d.status);
  }
  return desfechos;
}

beforeEach(() => vi.clearAllMocks());

describe("#5530 — a fala retida conta no teto de respostas da conversa", () => {
  it("cabe uma: a segunda fala retida NÃO sai como N+1", async () => {
    const c = conversa(N - 1);
    expect(await reterEPassar(c, PROMESSA, "A entrega é à terça-feira. Vou chamar o gerente para te responder.")).toEqual(["sent", "teto_de_respostas"]);
    expect(c.recebidas).toEqual([PROMESSA]);
    expect(c.total(), `o cliente recebeu ${c.total()} respostas com teto ${N}`).toBe(N);
  });

  it("controle: o mesmo pool e o mesmo teto vetam o send_message na N+1 (a sonda conta de verdade)", async () => {
    const c = conversa(N);
    const veto = await sendMessage(c, "Mais uma coisa.");
    expect(veto.status === "vetoed" ? veto.code : veto.status).toBe("teto_de_respostas");
    expect(c.recebidas).toEqual([]);
  });
});

describe("#5530 — a fiação: a fala retida recebe o MESMO teto do send_message", () => {
  const fonte = readFileSync(join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"), "utf8");

  it("o que foi retido volta pelo próprio send_message: não há outra cadeia para ele", () => {
    expect(fonte).toMatch(/enviar: \(\) => comRascunho\(enviar\)\(\{ \.\.\.args, ainda_falta_responder: 'nao' \}, chamada\)/);
    expect(fonte.match(/execute: comRascunho\(async \(\{\s*body: corpoDoModelo,/g) ?? []).toHaveLength(1);
    expect(fonte.match(/rascunhos\.guardar\(/g) ?? []).toHaveLength(1);
  });

  it("send_message, a fala retida e send_template resolvem o teto pela MESMA função", () => {
    expect(fonte.match(/const tetoDoTurnoDeResposta = /g) ?? []).toHaveLength(1);
    // #6127: o `send_template` também passa pelo teto de respostas por conversa.
    expect(fonte.match(/await tetoDoTurnoDeResposta\(\)/g) ?? []).toHaveLength(2);
  });
});
