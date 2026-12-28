/**
 * WHAT THE MODEL WROTE AND DID NOT LEAVE, but could (#5525).
 *
 * `casePromiseGate` (`before-send.ts`) refuses a message that counts on a person nobody called, and tells
 * the model that it is kept. Once a person is called the promise is true, so it leaves with the handover:
 * whole, as the call it was (a photo leaves with its text), through the guards of any message, and before
 * the text of the call, whatever that one says. Nothing is cut and nothing is joined.
 *
 * What takes its place:
 *   - a message that left, unless all it does is ask the customer to wait;
 *   - the next attempt, when the only thing missing was the declaration (`falta_declarar`);
 *   - a text of the call that is refused and gives another number, which may be its correction.
 * Whatever loses its place is returned to the caller, for the person who takes over: nothing dies in
 * silence.
 *
 * There is no flush, timer or send of its own here.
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
  /** The model tries another message. Returns what that leaves without a place. */
  tentou(passo: number): Rascunho[];
  /** `true` when the refusal `codigo` keeps the message. */
  guardar(codigo: string, rascunho: Rascunho): boolean;
  /** A message reached the customer. Returns what it took the place of. */
  saiu(corpo: string, passo: number): Rascunho[];
  /** Takes them out, in order: all, or the ones asked for. */
  tirar(quais?: (r: Rascunho) => boolean): Rascunho[];
  ha(): boolean;
  /** Kept only because it did not say what it was. */
  tirarPorDeclarar(): Rascunho | null;
}

export function criarRascunhos(): Rascunhos {
  let guardados: (Rascunho & { porDeclarar: boolean })[] = [];
  const tirar = (quais: (r: Rascunho & { porDeclarar: boolean }) => boolean): Rascunho[] => {
    const saem = guardados.filter(quais);
    guardados = guardados.filter((r) => !saem.includes(r));
    return saem;
  };
  return {
    tentou: (passo) => tirar((r) => r.porDeclarar && r.passo !== passo),
    guardar: (codigo, rascunho) => {
      if (!RETEM.has(codigo) || rascunho.corpo.trim() === '') return false;
      // The same message written again: the later one stays.
      tirar((r) => ehDuplicadoOuProximo(rascunho.corpo, r.corpo));
      guardados.push({ ...rascunho, porDeclarar: codigo === FALTA_DECLARAR.code });
      return true;
    },
    saiu: (corpo, passo) => (soPedeEspera(corpo) ? [] : tirar((r) => r.passo !== passo)),
    tirar: (quais = () => true) => tirar(quais),
    ha: () => guardados.length > 0,
    tirarPorDeclarar: () => tirar((r) => r.porDeclarar)[0] ?? null,
  };
}

/**
 * Each says a number that the other does not: 90 euros in one, 100 in the other. The earlier one may be
 * what the later one corrected.
 */
export function numerosDiferentes(a: string, b: string): boolean {
  const [de, para] = [a, b].map((t) => new Set(t.match(/\d+/g) ?? [])) as [Set<string>, Set<string>];
  return [...de].some((n) => !para.has(n)) && [...para].some((n) => !de.has(n));
}

/** Calls that take a note or send, and bring nothing that would change a message already written. Any other,
 * and any tool to come, counts as reading: in doubt, a person. */
const SO_REGISTA = new Set([
  'send_message', 'send_template', 'crm_send_material', 'finish_without_reply', 'update_lead_state', 'save_lead_note', 'schedule_followup',
  'crm_schedule_followup', 'crm_add_case_note', 'crm_create_task', 'crm_update_task', 'crm_create_lead', 'crm_update_lead',
  'crm_move_lead_stage', 'crm_update_contact', 'crm_link_contact_to_lead', 'crm_manage_tags', 'crm_propose_contact_field',
  'crm_propose_lead_fields_from_document', 'crm_save_lead_diagnosis', 'crm_save_org_memory', 'crm_set_conversation_sector',
]);

/** The model read something after that message, and wrote it without that. */
export function consultouDepois(mensagens: readonly ModelMessage[], chamada: string): boolean {
  const chamadas = mensagens.map((m) =>
    m.role === 'assistant' && Array.isArray(m.content) ? m.content.filter((p) => p.type === 'tool-call') : [],
  );
  const onde = chamadas.findIndex((ps) => ps.some((p) => p.toolCallId === chamada));
  return onde >= 0 && chamadas.slice(onde + 1).some((ps) => ps.some((p) => !SO_REGISTA.has(p.toolName)));
}
