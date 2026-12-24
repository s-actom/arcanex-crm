import type pg from 'pg';

import { traduzir } from '@/lib/i18n/dicionario';

import type { Logger } from '../../obs/logger';
import type { DeclaracaoDoTurno } from '../declaracao';
import type { Idioma } from '../idioma-do-turno';

/**
 * THE CUSTOMER IS WAITING FOR A PERSON AND NOBODY KNOWS.
 *
 * The rules hand over the requests they recognise, and the model hands over by calling its tool.
 * What is left is the request nobody acted on, and the promise ("I will transfer you") with no
 * handover behind it. In both, the close of the turn says that the customer is waiting
 * (`espera_humano`), and the team is told in the Central. It does not depend on phrases, so
 * it holds in every language.
 *
 * It only tells: the conversation is not handed over and the AI keeps answering.
 *
 * Whether something already happened is read from the DATABASE, not from what the turn believes:
 * a handover that failed half-way leaves the customer waiting just the same. There is nothing to
 * tell when the conversation is closed, is with somebody (unless they left the AI answering for
 * them), was handed over (the AI is silenced), or has a case waiting for the team. A case waiting
 * for the CUSTOMER does not count: the team was told to wait too, and nothing rings.
 *
 * It is the notice that already exists for this request (`jev_pedido_de_humano`): one per
 * conversation by a unique index, closed by a trigger when somebody takes over. None of that
 * needs Jev on, and a request noticed by both is still one notice. A new request brings back the
 * notice somebody had resolved.
 */
export const WAITING_FOR_PERSON_NOTICE = {
  title: 'Um cliente espera falar com uma pessoa',
  body:
    'Nesta conversa, o cliente pediu para falar com alguém da equipe, ou o assistente disse que alguém o ' +
    'atenderia. A conversa não foi passada e o assistente continua respondendo. Abra a conversa e decida se ' +
    'alguém da equipe assume o atendimento.',
} as const;

export async function avisarQuemEsperaPessoa(turno: {
  pool: pg.Pool;
  runLog: Logger;
  tenantId: string;
  conversationId: string;
  idiomaDaOrg: Idioma;
  declaracao: DeclaracaoDoTurno | null;
}): Promise<void> {
  const { pool, runLog, tenantId, conversationId, idiomaDaOrg, declaracao } = turno;
  if (declaracao?.espera_humano !== true) return;
  try {
    const { rowCount } = await pool.query(
      `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
       select c.organization_id, 'jev_pedido_de_humano', 'warn', $3, $4, 'conversation', c.id
         from conversations c
        where c.organization_id = $1 and c.id = $2
          and c.status in ('open','pending','claimed','ai_handling')
          and (c.assigned_to_user_id is null or c.metadata -> 'ai_com_dono' = 'true'::jsonb)
          and (c.bot_silenced_until is null or c.bot_silenced_until <= now())
          and not exists (select 1 from agent_cases k
                           where k.organization_id = c.organization_id and k.conversation_id = c.id
                             and k.status = 'awaiting_human')
       on conflict (organization_id, kind, ref_id) where kind in ('jev_pedido_de_humano','jev_parar_de_receber')
       do update set status = 'open', resolved_at = null, created_at = now(),
                     title = excluded.title, body = excluded.body`,
      [
        tenantId,
        conversationId,
        traduzir(WAITING_FOR_PERSON_NOTICE.title, idiomaDaOrg),
        traduzir(WAITING_FOR_PERSON_NOTICE.body, idiomaDaOrg),
      ],
    );
    runLog.info('cliente à espera de uma pessoa', { avisou_a_equipe: rowCount === 1 });
  } catch (err) {
    // The customer has already been answered: the turn does not fail because of the notice.
    runLog.error('aviso de cliente à espera de uma pessoa não foi gravado (segue)', {
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
  }
}
