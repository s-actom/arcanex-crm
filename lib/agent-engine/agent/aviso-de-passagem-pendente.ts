/**
 * WHAT THE MODEL WROTE AND DID NOT LEAVE, but could (#5525).
 *
 * `casePromiseGate` (`before-send.ts`) refuses a message that counts on a person nobody called, and tells
 * the model to write its answer in `aviso_ao_cliente` of `request_human_handoff`. Once a person is called
 * the promise is true, so the message is kept: whole, as the call it was (a photo leaves with its text),
 * and it leaves with the handover through the guards of any message. Nothing is cut and nothing is joined.
 *
 * What takes its place:
 *   - the text of the handover, when the model wrote it after reading the refusal and it leaves;
 *   - a message that left, unless all it does is ask the customer to wait;
 *   - the next attempt, when the only thing missing was the declaration (`falta_declarar`).
 * A message refused for its content never does: it could not leave, and goes to the person who takes over.
 *
 * There is no flush, timer or send of its own here. What is not read by a handover dies with the turn.
 */
import type { ModelMessage } from 'ai';

import { soPedeEspera } from '../guardrails/promessas-do-texto';
import { ehDuplicadoOuProximo } from './near-dup';
import { FALTA_DECLARAR } from './turno-mudo';

/** O `code` do veto do `casePromiseGate` com os casos desligados (#5525). */
export const CODIGO_DA_PROMESSA_RETIDA = 'handoff_promise_without_handoff';

const RETEM = new Set<string>([CODIGO_DA_PROMESSA_RETIDA, 'case_promise_without_case', FALTA_DECLARAR.code]);

export interface Rascunho {
  corpo: string;
  /**
   * Which step of the model wrote it. The calls of one step are written together, before the model knows
   * what came of any of them, so none of them corrects another.
   */
  passo: number;
  chamada: string;
  /** The same call again. */
  enviar: () => Promise<unknown>;
}

export interface Rascunhos {
  /** The model tries another message. */
  tentou(passo: number): void;
  /** `true` when the refusal `codigo` keeps the message. */
  guardar(codigo: string, rascunho: Rascunho): boolean;
  /** A message reached the customer. */
  saiu(corpo: string, passo: number): void;
  /** What leaves with a handover, in order, once. With `campo`, the text of the call: only what stands beside it. */
  tirar(campo?: { corpo: string; passo: number }): Rascunho[];
  ha(): boolean;
  /** Kept only because it did not say what it was. */
  tirarPorDeclarar(): Rascunho | null;
}

export function criarRascunhos(): Rascunhos {
  let guardados: (Rascunho & { porDeclarar: boolean })[] = [];
  return {
    tentou: (passo) => {
      guardados = guardados.filter((r) => !r.porDeclarar || r.passo === passo);
    },
    guardar: (codigo, rascunho) => {
      if (!RETEM.has(codigo) || rascunho.corpo.trim() === '') return false;
      // The same message written again: the later one stays.
      guardados = guardados.filter((r) => !ehDuplicadoOuProximo(rascunho.corpo, r.corpo));
      guardados.push({ ...rascunho, porDeclarar: codigo === FALTA_DECLARAR.code });
      return true;
    },
    saiu: (corpo, passo) => {
      if (!soPedeEspera(corpo)) guardados = guardados.filter((r) => r.passo === passo);
    },
    tirar: (campo) => {
      const saem = guardados.filter(
        (r) => campo === undefined || (r.passo === campo.passo && !ehDuplicadoOuProximo(campo.corpo, r.corpo)),
      );
      guardados = guardados.filter((r) => !saem.includes(r));
      return saem;
    },
    ha: () => guardados.length > 0,
    tirarPorDeclarar: () => {
      const r = guardados.find((g) => g.porDeclarar) ?? null;
      guardados = guardados.filter((g) => g !== r);
      return r;
    },
  };
}

/** The model called something else after that message, and wrote it without what it then read. */
export function consultouDepois(mensagens: readonly ModelMessage[], chamada: string): boolean {
  const chamadas = mensagens.map((m) =>
    m.role === 'assistant' && Array.isArray(m.content) ? m.content.filter((p) => p.type === 'tool-call').map((p) => p.toolCallId) : [],
  );
  const onde = chamadas.findIndex((ids) => ids.includes(chamada));
  return onde >= 0 && chamadas.slice(onde + 1).some((ids) => ids.length > 0);
}
