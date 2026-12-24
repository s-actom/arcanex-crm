/**
 * A PROMESSA DE PASSAGEM RETIDA (#5525).
 *
 * ## O que este módulo guarda, e por quê
 *
 * Com os casos desligados, o `casePromiseGate` (`before-send.ts`) veta a fala do
 * modelo que anuncia a passagem para humano sem `request_human_handoff` no turno
 * — e devolve o motivo ao modelo para ele chamar a tool. Mas a frase não é lixo:
 * ela é o aviso que o cliente devia ler. O modelo é mandado chamar a tool sem
 * escrever o aviso, mas há os que escrevem primeiro, e depois dela nada sai
 * (`request_human_handoff` grava `force_human`, e o `stopGate` cala todo envio). Então o corpo vetado fica AQUI e sai
 * na hora da passagem, pela cadeia do aviso de escalação, antes do `force_human`.
 *
 * ## The rule: what the model wrote is never thrown away
 *
 * The held text usually carries the answer too ("O plano custa 100 euros. Vou chamar alguém da equipe").
 * So it is kept whatever its declaration and however it ends, a text only takes its place when it
 * already contains it, and when a person is called it leaves once, without what nobody could keep
 * once the AI is gone (`texto-retido.ts`), followed by the notice.
 *
 *   1. `reterPromessaDePassagem`: only a veto that asks for a person, or a missing declaration, holds
 *      a text. One held for its content (a price without a source) stays out for good;
 *   2. `decidirAvisoAntesDaPassagem`: what leaves before the handover. Read ONCE.
 *
 * There is no flush, timer or send of its own here: it leaves when a person is called, by the model
 * or by the closing of the turn. If the AI goes on with the conversation instead, its next message is
 * the answer, and this dies with the turn.
 */

import { FALTA_DECLARAR } from './turno-mudo';
import { juntar, oQueSai } from './texto-retido';

/** O `code` do veto do `casePromiseGate` que produz a retenção (#5525). */
export const CODIGO_DA_PROMESSA_RETIDA = 'handoff_promise_without_handoff';

/** Um corpo, no máximo — a promessa pendente do turno. */
export type AvisoDePassagemPendente = { corpo: string | null };

export function criarAvisoDePassagemPendente(): AvisoDePassagemPendente {
  return { corpo: null };
}

const RETEM = new Set<string>([CODIGO_DA_PROMESSA_RETIDA, 'case_promise_without_case', FALTA_DECLARAR.code]);

/**
 * Keeps a message that did not leave because it promises a person, or does not say what it is.
 *
 * `true` when it did: the caller logs it. A veto of another family (`followup_promise_without_followup`,
 * `spinning`…) gives `false` and leaves what was held as it was.
 */
export function reterPromessaDePassagem(
  pendente: AvisoDePassagemPendente,
  codigo: string | undefined,
  corpo: string,
  nomes?: readonly string[],
): boolean {
  if (codigo === undefined || !RETEM.has(codigo)) return false;
  if (corpo.trim() === '') return false;
  pendente.corpo = pendente.corpo === null ? corpo : juntar(pendente.corpo, corpo, nomes);
  return true;
}

/** O que pode sair antes de a passagem gravar `force_human`. */
export type AvisoAntesDaPassagem = {
  /** What is left of the held text. It leaves FIRST. */
  corpoRetido: string | null;
  /** It already says that a person comes: no other notice follows it. */
  anuncia?: true;
  /** The customer has not read yet that a person comes. */
  piso: boolean;
};

/**
 * Decides what leaves before the handover, and consumes the held text: a second handover in the same
 * turn does not repeat it.
 */
export function decidirAvisoAntesDaPassagem(
  pendente: AvisoDePassagemPendente,
  jaAnunciou: boolean,
  opcoes: { lidos?: readonly string[]; nomes?: readonly string[] | undefined } = {},
): AvisoAntesDaPassagem {
  const { texto, anuncia } = oQueSai(pendente.corpo ?? '', { ...opcoes, jaAnunciou });
  pendente.corpo = null;
  return { corpoRetido: texto === '' ? null : texto, ...(anuncia ? { anuncia } : {}), piso: !jaAnunciou };
}
