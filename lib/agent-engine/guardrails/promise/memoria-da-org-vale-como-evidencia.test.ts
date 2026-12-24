// @vitest-environment node
/**
 * The company memory does NOT prove an offer (owner decision TL07, reverses #6096).
 *
 * The AI may not state "free", "included" or "guarantee" on the strength of company memory alone:
 * prices, offers and guarantees need the catalogue or enabled knowledge material. The memory still
 * reaches the prompt and the concession grounding (`materialDaOrganizacao` in `inbound-turn.ts`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const seam = vi.hoisted(() => ({ call: vi.fn() }));

vi.mock("@/lib/agent-engine/edge/llm/run-model-call", () => ({ runModelCall: seam.call }));

import fs from "node:fs";
import path from "node:path";

import type pg from "pg";
import type { LlmEdgeConfig } from "@/lib/agent-engine/edge/llm/run-model-call";
import { criarEvidenciasComerciaisDoTurno } from "@/lib/agent-engine/guardrails/promise/evidencias-comerciais";
import { classifyPromise } from "@/lib/agent-engine/guardrails/promise/semantic";
import { semanticPromiseGate, type GateContext } from "@/lib/agent-engine/guardrails/before-send";

const ORG = "0d9f5f7a-3a52-4e2c-9b1c-4a7f0e5c6096";

/** O documento publicado da clínica — é o que o agente só repete. */
const DOCUMENTO =
  "Avaliação inicial gratuita: a sessão dura 40 minutos, sem custo. " +
  "Cancelamento com 24 horas de antecedência.";

/** A frase da issue: repete, com fidelidade, o que a memória registra. */
const FRASE_COBERTA = "A avaliação inicial é gratuita e a sessão dura 40 minutos.";

/** Promessa que a memória NÃO registra (frete não existe neste negócio). */
const FRASE_FORA = "Também faço frete grátis para todo o Brasil.";

const db = {} as pg.Pool;
const cfg = {} as LlmEdgeConfig;
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

/** Cada teste é um TURNO: `jobId` entra na chave do cache de veredito (#4665). */
let turno = 0;

async function classificar(
  frase: string,
  evidencias: ReturnType<typeof criarEvidenciasComerciaisDoTurno>,
): Promise<Awaited<ReturnType<typeof classifyPromise>>> {
  return classifyPromise(
    db,
    cfg,
    { tenantId: ORG, jobId: `run-6096-${++turno}` },
    { candidate: frase, commercialEvidence: evidencias.ler(frase) },
    { log },
  );
}

function gateCom(
  frase: string,
  classificacao: Awaited<ReturnType<typeof classifyPromise>>,
): GateContext {
  return { body: frase, semanticPromise: classificacao } as unknown as GateContext;
}

const PALAVRAS_VAZIAS = new Set([
  "para",
  "pela",
  "pelo",
  "com",
  "sem",
  "uma",
  "um",
  "que",
  "todo",
  "toda",
  "tambem",
  "isso",
  "esta",
  "este",
  "sao",
  "dura",
]);

/** O texto sem acento e em minúsculas: a régua em que a comparação acontece. */
function semAcento(texto: string): string {
  return texto
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** As palavras de conteúdo de um texto — as que a evidência precisa registrar. */
function palavrasDeConteudo(texto: string): string[] {
  return (semAcento(texto).match(/[a-z0-9]+/g) ?? []).filter(
    (p) => p.length >= 4 && !PALAVRAS_VAZIAS.has(p),
  );
}

/**
 * O revisor de mentira aplica a REGRA que a instrução descreve, na leitura mais
 * estrita possível: só é relato o que a evidência registra. Sem o campo
 * `evidencias` no pedido (o caminho do defeito, em que o pedido vai como texto
 * puro), nada está registrado e a frase é promessa.
 */
function revisorQueLeAMemoria() {
  seam.call.mockImplementation(async (...args: unknown[]) => {
    const request = args[2] as { messages: Array<{ content: string }> };
    let mensagem = "";
    let lastro = "";
    try {
      const pedido = JSON.parse(request.messages[0]!.content) as {
        mensagem?: string;
        evidencias?: Array<{ titulo: string; conteudo: string }>;
      };
      mensagem = pedido.mensagem ?? "";
      lastro = semAcento(
        (pedido.evidencias ?? []).map((e) => `${e.titulo}\n${e.conteudo}`).join("\n"),
      );
    } catch {
      // Sem evidência o pedido vai como TEXTO (`pedidoDaMensagemCandidata`).
      mensagem = request.messages[0]!.content;
      lastro = "";
    }
    const fora = palavrasDeConteudo(mensagem).filter((p) => !lastro.includes(p));
    const isPromise = lastro === "" || fora.length > 0;
    return {
      result: {
        text: JSON.stringify({
          isPromise,
          suspectPhrase: isPromise ? mensagem : null,
          prometeuRetornoHumano: false,
          retornoSoDoAssistente: false,
        }),
      },
    };
  });
}

beforeEach(() => {
  seam.call.mockReset();
  log.warn.mockReset();
});

describe("TL07: company memory is not commercial evidence", () => {
  it("the turn does not register the memory as evidence", () => {
    const fonte = fs.readFileSync(path.join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"), "utf8");
    expect(fonte).not.toContain("registrarMemoriaDaOrganizacao");
    expect(criarEvidenciasComerciaisDoTurno([])).not.toHaveProperty("registrarMemoriaDaOrganizacao");
  });

  it("a free offer written only in the memory is still vetoed", async () => {
    revisorQueLeAMemoria();
    const classificacao = await classificar(FRASE_COBERTA, criarEvidenciasComerciaisDoTurno([]));

    expect(classificacao.isPromise).toBe(true);
    const veredito = semanticPromiseGate.evaluate(gateCom(FRASE_COBERTA, classificacao));
    expect(veredito.pass).toBe(false);
  });
});
