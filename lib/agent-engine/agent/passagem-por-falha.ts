/**
 * The AI gave up on a customer message: a person gets the conversation.
 *
 * One place for every way of giving up. The queue marks a turn `dead` from two statements
 * (`failJob` and the lease reaper) after any error: model down or timing out, invalid response,
 * no backup key, attempts exhausted, worker gone. This sweep finds those turns, claims each once
 * and hands the conversation over. A refused send does not kill the job, so it calls
 * `passarConversaPorFalha` directly.
 */
import type pg from 'pg';

import { traduzir } from '@/lib/i18n/dicionario';
import { montarBriefingDaPassagem } from '@/lib/escalacao/briefing-da-passagem';
import type { Logger } from '../obs/logger';
import { fatosDaOrganizacao } from './fatos-da-organizacao';
import { performHumanHandoff } from './human-handoff';

/** Dead turns older than this stay as they are: an upgrade must not reopen last month's failures. */
const JANELA_DA_VARREDURA = '24 hours';
const MARCA = 'handoff_por_falha';
const TITULO = 'A IA não conseguiu responder a {nome} — assuma a conversa';

export interface ConversaComFalha {
  organizationId: string;
  contactId: string;
  conversationId: string;
}

/** Hands over unless a person already has the conversation, it is closed, or the customer was answered. */
export async function passarConversaPorFalha(
  pool: pg.Pool,
  alvo: ConversaComFalha,
  log: Logger,
): Promise<void> {
  const { rows } = await pool.query<{
    status: string;
    assigned_to_user_id: string | null;
    silenciada: boolean;
    force_human: boolean;
    respondida: boolean;
    nome: string | null;
  }>(
    `select c.status, c.assigned_to_user_id, ct.force_human, ct.name as nome,
            coalesce(c.bot_silenced_until > now(), false) as silenciada,
            coalesce(c.last_outbound_at >= coalesce(c.last_inbound_at, c.last_outbound_at), false) as respondida
       from conversations c
       join contacts ct on ct.organization_id = c.organization_id and ct.id = c.contact_id
      where c.organization_id = $1 and c.id = $2 and c.contact_id = $3`,
    [alvo.organizationId, alvo.conversationId, alvo.contactId],
  );
  const c = rows[0];
  if (!c || c.assigned_to_user_id || c.silenciada || c.force_human || c.respondida) return;
  if (['resolved', 'closed', 'archived'].includes(c.status)) return;

  const idioma = (await fatosDaOrganizacao(pool, alvo.organizationId, log)).idioma;
  const briefing = montarBriefingDaPassagem({
    checkpoint: null,
    motivo: { codigo: 'low_confidence' },
    idioma,
  });
  await performHumanHandoff(
    pool,
    { tenantId: alvo.organizationId, leadId: alvo.contactId, conversationId: alvo.conversationId },
    {
      reason: 'falha_da_ia',
      // Who is waiting, in the organization's language: the notice is stored as written.
      ...(c.nome ? { inboxTitle: traduzir(TITULO, idioma).replace('{nome}', () => c.nome!) } : {}),
      conversationSummary: briefing.body,
      passagem: { origem: 'runtime_nativo', motivoCodigo: 'low_confidence', briefing, idioma },
      log,
    },
  );
}

/** Idempotent and safe to run on every tick: the mark in the payload is the claim. Never throws. */
export async function passarFalhasDaIaParaPessoa(pool: pg.Pool, log: Logger): Promise<void> {
  try {
    const { rows } = await pool.query<{
      id: string;
      organization_id: string;
      contact_id: string;
      payload: Record<string, unknown>;
    }>(
      `update job_queue j
          set payload = coalesce(j.payload, '{}'::jsonb) || jsonb_build_object('${MARCA}', now())
        where j.id in (
          select id from job_queue
           where status = 'dead' and kind in ('inbound_turn', 'case_reply_turn')
             and contact_id is not null and created_at > now() - interval '${JANELA_DA_VARREDURA}'
             and not coalesce(payload, '{}'::jsonb) ? '${MARCA}'
           order by created_at
           limit 50
           for update skip locked)
       returning j.id, j.organization_id, j.contact_id, j.payload`,
    );
    for (const job of rows) {
      try {
        const conversationId = await conversaDoJob(pool, job.organization_id, job.payload);
        if (conversationId) {
          await passarConversaPorFalha(
            pool,
            { organizationId: job.organization_id, contactId: job.contact_id, conversationId },
            log,
          );
        }
      } catch (err) {
        log.error('AI failure not handed over, will try again', {
          job_id: job.id,
          error: err instanceof Error ? err.message.slice(0, 200) : String(err),
        });
        await pool.query(`update job_queue set payload = payload - '${MARCA}' where id = $1`, [job.id]);
      }
    }
  } catch (err) {
    log.error('sweep of failed AI turns did not run', {
      error: err instanceof Error ? err.message.slice(0, 200) : String(err),
    });
  }
}

async function conversaDoJob(
  pool: pg.Pool,
  organizationId: string,
  payload: Record<string, unknown>,
): Promise<string | null> {
  if (typeof payload.conversation_id === 'string') return payload.conversation_id;
  if (typeof payload.case_id !== 'string') return null;
  const { rows } = await pool.query<{ conversation_id: string | null }>(
    'select conversation_id from agent_cases where organization_id = $1 and id = $2',
    [organizationId, payload.case_id],
  );
  return rows[0]?.conversation_id ?? null;
}
