/**
 * RECUSA DEFINITIVA DO CANAL ENCERRA O TURNO — SEM RE-TENTAR, COM AVISO.
 *
 * Antes: todo `failed` do envio lançava no fim do turno ("run re-tentado pela
 * fila"). Para uma queda do provedor (5xx, rede) isso é o certo — a próxima
 * tentativa sai. Para uma recusa do CONTEÚDO (4xx: formato, mídia, conversa)
 * era um laço: a fila re-rodava o turno inteiro, o modelo escrevia de novo, o
 * canal recusava de novo, e cada volta deixava mais um balão vermelho na
 * conversa do cliente (medido ao vivo em 15/11/2026, áudio numa rede social).
 *
 * A natureza nasce no adapter e chega aqui pronta no desfecho
 * (`ChannelSendResult.permanente` — ver `lib/channels/falha-de-envio.ts`). Este
 * módulo só decide o que o turno faz com ela.
 *
 * Mandar duas vezes é pior que não mandar: a falha permanente NUNCA vira nova
 * tentativa, nem neste turno nem pela fila. Quem resolve é uma pessoa, avisada
 * na Central.
 *
 * One notice, not two: when the conversation goes to a person, the handover notice carries the
 * reason (`passagem-por-falha.ts`). The notice of this module is for the refusal nobody takes over.
 */
import type pg from 'pg';

import { CHAVE_DA_FALHA_DE_ENVIO } from '@/lib/channels/falha-de-envio';
import { fraseDaFalhaDeCanal } from '@/lib/channels/frases-de-falha';
import { traduzir } from '@/lib/i18n/dicionario';
import type { Idioma } from '@/lib/i18n/idiomas';

import type { ChannelSendResult } from '../channel-adapter';
import { acrescentarAoAvisoDaPassagem, insertInboxItem } from '../db/repository';
import type { Logger } from '../obs/logger';
import { fatosDaOrganizacao } from './fatos-da-organizacao';

type Queryable = Pick<pg.Pool, 'query'>;

/**
 * O que o fim do turno faz com os envios dele.
 *
 *   - `retentar`: houve falha TRANSITÓRIA — o turno lança e a fila re-tenta.
 *     Ganha da permanente: a próxima volta pode entregar o que caiu, e a recusa
 *     definitiva do mesmo corpo não sai de novo (o `send_ledger` a devolve sem
 *     chamar o canal);
 *   - `falha_permanente`: só recusas definitivas — o turno termina, sem retry;
 *   - `segue`: nenhuma falha.
 */
export type DesfechoDosEnvios = 'segue' | 'retentar' | 'falha_permanente';

export function desfechoDosEnvios(outcomes: readonly ChannelSendResult[]): DesfechoDosEnvios {
  const falhas = outcomes.filter((o) => o.kind === 'failed');
  if (falhas.length === 0) return 'segue';
  if (falhas.some((o) => o.kind === 'failed' && o.permanente !== true)) return 'retentar';
  return 'falha_permanente';
}

/** O desfecho que o modelo vê quando o canal recusou em definitivo. */
export const ERRO_DA_FALHA_PERMANENTE = {
  code: 'envio_recusado_pelo_canal',
  message:
    'o canal recusou esta mensagem em definitivo — não reenvie nem reescreva neste turno: ' +
    'encerre o turno agora. A equipe foi avisada e vai assumir a conversa.',
} as const;

/** Título FIXO: é parte da chave do dedupe (`kind_ref_e_titulo`) — mudar o texto reabre avisos. */
export const TITULO_DO_AVISO_DE_FALHA_PERMANENTE =
  'A IA não conseguiu responder: o canal recusou a mensagem';

/** The turn saw the message leave, and a receipt or a reconciliation failed it afterwards. */
export const RECUSADA_DEPOIS_SQL = (ledger: string, mensagem: string): string =>
  `(${ledger}.status in ('accepted', 'queued') and ${mensagem}.status = 'failed')`;

/**
 * Why the channel refused for good what this job tried to send, read from the refused message.
 * In the language of the organization. Null when nothing of this job was refused for good. The text
 * the provider sent stays in the conversation: it can carry what the notice may not show.
 *
 * What the channel accepted and refused later (`RECUSADA_DEPOIS_SQL`) counts, whatever its code: the
 * turn is over and nothing will send it again.
 */
export async function motivoDaRecusa(
  db: Queryable,
  { organizationId, jobId }: { organizationId: string; jobId: string },
  idioma: Idioma,
): Promise<string | null> {
  const { rows } = await db.query<{ error_code: string | null }>(
    `select m.error_code
       from send_ledger l
       join messages m on m.organization_id = l.organization_id and m.id = l.crm_message_id
      where l.organization_id = $1 and l.job_id = $2
        and (${RECUSADA_DEPOIS_SQL('l', 'm')}
          or (l.status = 'failed' and m.status = 'failed' and m.metadata->$3::text->>'natureza' = 'permanente'))
      order by l.seq desc limit 1`,
    [organizationId, jobId, CHAVE_DA_FALHA_DE_ENVIO],
  );
  return rows[0] ? traduzir(fraseDaFalhaDeCanal(rows[0].error_code) ?? 'O canal recusou o envio', idioma) : null;
}

/**
 * Avisa a equipe na Central, um aviso ABERTO por conversa (dedupe
 * `kind_ref_e_titulo`, o molde de `teto-de-respostas.ts`), com o motivo da recusa.
 * If a person was already called, the reason goes into that notice instead.
 *
 * **Nunca lança.** A falha já está registrada na mensagem e no log; o aviso é
 * camada auxiliar, e falhar nele não pode transformar o fim do turno num retry
 * — que é justamente o laço que este módulo fecha.
 */
export async function avisarEquipeDaFalhaPermanenteDeEnvio(
  db: Queryable,
  input: { organizationId: string; conversationId: string; jobId: string; log?: Logger },
): Promise<void> {
  try {
    const { idioma } = await fatosDaOrganizacao(db, input.organizationId, input.log);
    const motivo = (await motivoDaRecusa(db, input, idioma)) ?? traduzir('O canal recusou o envio', idioma);
    if (await acrescentarAoAvisoDaPassagem(db, input.organizationId, input.conversationId, motivo)) return;
    await insertInboxItem(
      db,
      input.organizationId,
      {
        kind: 'other',
        severity: 'warn',
        title: TITULO_DO_AVISO_DE_FALHA_PERMANENTE,
        body:
          'O canal recusou a resposta da IA nesta conversa, e o sistema não vai tentar de novo: ' +
          'repetir só repetiria a recusa. Abra a conversa para ver o motivo na mensagem que falhou ' +
          `e responda o cliente. ${motivo}`,
        refKind: 'conversation',
        refId: input.conversationId,
      },
      'kind_ref_e_titulo',
    );
  } catch (err) {
    input.log?.warn('falha permanente de envio: aviso na Central não gravado', {
      conversation_id: input.conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}
