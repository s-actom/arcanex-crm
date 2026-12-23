/**
 * The AI gave up on a customer message: a person gets the conversation.
 *
 * The queue marks a turn `dead` from two statements (`failJob` and the lease reaper) after any
 * error. This sweep finds those turns and hands the conversation over. A refused send and a turn
 * that ends without a reply do not kill the job, so they call `passarConversaPorFalha` directly.
 *
 * Every job is marked twice: started before the handover, done after it. A restart between the two
 * leaves the started mark, and the next sweep repeats the handover.
 */
import type pg from 'pg';

import { traduzir } from '@/lib/i18n/dicionario';
import { preencher } from '@/lib/i18n/idioma-do-aviso';
import { montarBriefingDaPassagem } from '@/lib/escalacao/briefing-da-passagem';
import { registrarPassagem } from '@/lib/escalacao/passagem';
import { cancelPendingCronsForLead } from '../cron/scheduler';
import { insertInboxItem } from '../db/repository';
import type { Logger } from '../obs/logger';
import { fatosDaOrganizacao } from './fatos-da-organizacao';
import { registrarRetornoNaoEnviado } from './human-cases';
import { performHumanHandoff } from './human-handoff';

/** Counted from the death of the job: an upgrade must not reopen last month's failures. */
const JANELA_DA_VARREDURA = '24 hours';
const INICIO = 'handoff_iniciado';
const FEITO = 'handoff_por_falha';
/** More handovers than this, in ten minutes, for one organization and cause, is one outage. */
const LIMITE_DE_AVISOS_SOLTOS = 10;
const JANELA_DA_FALHA_EM_MASSA = '10 minutes';
const TITULO = 'A IA não conseguiu responder a um cliente — assuma a conversa';

export interface ConversaComFalha {
  organizationId: string;
  contactId: string;
  conversationId: string;
}

export interface OpcoesDaPassagem {
  /** A previous attempt started and did not finish: what it already changed does not skip it. */
  retomar?: boolean;
  /** Outage: the conversation goes to the queue without its own notice. */
  semAviso?: boolean;
}

/**
 * Hands over unless a person already has the conversation, it is closed, or the customer was
 * answered. Answered means a message the channel accepted after the customer's last one: a failed
 * or held send also moves `last_outbound_at`, so that column cannot say it.
 */
export async function passarConversaPorFalha(
  pool: pg.Pool,
  alvo: ConversaComFalha,
  log: Logger,
  opts: OpcoesDaPassagem = {},
): Promise<boolean> {
  const { rows } = await pool.query<{
    status: string;
    assigned_to_user_id: string | null;
    silenciada: boolean;
    force_human: boolean;
    respondida: boolean;
    avisada: boolean;
  }>(
    `select c.status, c.assigned_to_user_id, ct.force_human,
            coalesce(c.bot_silenced_until > now(), false) as silenciada,
            exists (select 1 from messages m
                     where m.organization_id = c.organization_id and m.conversation_id = c.id
                       and m.direction = 'outbound' and m.status in ('sent', 'delivered', 'read')
                       and m.created_at >= coalesce(c.last_inbound_at, '-infinity'::timestamptz)) as respondida,
            exists (select 1 from agent_inbox_items i
                     where i.organization_id = c.organization_id and i.kind = 'handoff'
                       and i.ref_kind = 'conversation' and i.ref_id = c.id and i.status = 'open') as avisada
       from conversations c
       join contacts ct on ct.organization_id = c.organization_id and ct.id = c.contact_id
      where c.organization_id = $1 and c.id = $2 and c.contact_id = $3`,
    [alvo.organizationId, alvo.conversationId, alvo.contactId],
  );
  const c = rows[0];
  if (!c || c.assigned_to_user_id || c.respondida) return false;
  if (['resolved', 'closed', 'archived'].includes(c.status)) return false;
  if (opts.retomar ? c.avisada : c.silenciada || c.force_human) return false;

  const idioma = (await fatosDaOrganizacao(pool, alvo.organizationId, log)).idioma;
  const briefing = montarBriefingDaPassagem({ checkpoint: null, motivo: { codigo: 'falha_da_ia' }, idioma });
  const passagem = { origem: 'runtime_nativo' as const, motivoCodigo: 'falha_da_ia' as const, briefing, idioma };

  if (opts.semAviso) {
    await porNaFila(pool, alvo, passagem, log);
    return true;
  }
  await performHumanHandoff(
    pool,
    { tenantId: alvo.organizationId, leadId: alvo.contactId, conversationId: alvo.conversationId },
    {
      reason: 'falha_da_ia',
      // No customer name: the notice is read by members who cannot see this conversation.
      inboxTitle: traduzir(TITULO, idioma),
      conversationSummary: briefing.body,
      passagem,
      log,
    },
  );
  return true;
}

/** The state changes of a handover, without its notice. */
async function porNaFila(
  pool: pg.Pool,
  alvo: ConversaComFalha,
  passagem: {
    origem: 'runtime_nativo';
    motivoCodigo: 'falha_da_ia';
    briefing: ReturnType<typeof montarBriefingDaPassagem>;
  },
  log: Logger,
): Promise<void> {
  await pool.query('update contacts set force_human = true where organization_id = $1 and id = $2', [
    alvo.organizationId,
    alvo.contactId,
  ]);
  await pool.query(
    `update conversations
        set status = case when status = 'ai_handling' then 'pending' else status end,
            bot_silenced_until = 'infinity', last_handoff_at = now(), last_handoff_reason = 'falha_da_ia',
            active_ai_agent_id = null, active_intent = null, active_agent_set_at = null,
            active_agent_transfer_at = null
      where organization_id = $1 and id = $2`,
    [alvo.organizationId, alvo.conversationId],
  );
  await cancelPendingCronsForLead(pool, alvo.organizationId, alvo.contactId);
  const gravou = await registrarPassagem(pool, {
    organizationId: alvo.organizationId,
    contactId: alvo.contactId,
    conversationId: alvo.conversationId,
    casoId: null,
    motor: 'engine',
    ...passagem,
  });
  if (!gravou.gravada) log.warn('handover row not recorded', { error: gravou.erro });
}

interface TurnoMorto {
  id: string;
  organization_id: string;
  contact_id: string;
  kind: string;
  payload: Record<string, unknown> | null;
  last_error: string | null;
}

/** What makes two failures the same outage: the error without ids and numbers. */
const causaDe = (erro: string | null): string =>
  (erro ?? 'unknown')
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '#')
    .replace(/\d+/g, '#')
    .slice(0, 80);

/** Idempotent and safe to run on every tick. Never throws. */
export async function passarFalhasDaIaParaPessoa(pool: pg.Pool, log: Logger): Promise<void> {
  try {
    // One sweep at a time across workers: the marks below are not a lock.
    const trava = await pool.connect();
    try {
      const { rows } = await trava.query<{ ok: boolean }>(
        `select pg_try_advisory_lock(hashtext('${FEITO}')) as ok`,
      );
      if (!rows[0]?.ok) return;
      try {
        await varrer(pool, log);
      } finally {
        await trava.query(`select pg_advisory_unlock(hashtext('${FEITO}'))`);
      }
    } finally {
      trava.release();
    }
  } catch (err) {
    log.error('sweep of failed AI turns did not run', { error: mensagemDe(err) });
  }
}

const mensagemDe = (err: unknown): string => (err instanceof Error ? err.message.slice(0, 200) : String(err));

async function varrer(pool: pg.Pool, log: Logger): Promise<void> {
  const { rows } = await pool.query<TurnoMorto>(
    `select id, organization_id, contact_id, kind, payload, last_error
       from job_queue
      where status = 'dead' and kind in ('inbound_turn', 'case_reply_turn') and contact_id is not null
        and coalesce((payload->>'morto_em')::timestamptz, created_at) > now() - interval '${JANELA_DA_VARREDURA}'
        and not coalesce(payload, '{}'::jsonb) ? '${FEITO}'
      order by created_at
      limit 500`,
  );
  const grupos = new Map<string, TurnoMorto[]>();
  for (const job of rows) {
    const chave = `${job.organization_id}\n${causaDe(job.last_error)}`;
    grupos.set(chave, [...(grupos.get(chave) ?? []), job]);
  }

  for (const jobs of grupos.values()) {
    const organizationId = jobs[0]!.organization_id;
    const causa = causaDe(jobs[0]!.last_error);
    const { rows: recentes } = await pool.query<{ n: number }>(
      `select count(distinct payload->>'conversa_passada')::int as n from job_queue
        where organization_id = $1 and payload->>'causa_da_falha' = $2
          and (payload->>'${FEITO}')::timestamptz > now() - interval '${JANELA_DA_FALHA_EM_MASSA}'`,
      [organizationId, causa],
    );
    const emMassa = (recentes[0]?.n ?? 0) + jobs.length > LIMITE_DE_AVISOS_SOLTOS;

    for (const job of jobs) {
      try {
        await marcar(pool, job, { [INICIO]: new Date().toISOString(), causa_da_falha: causa });
        const passada = await tratar(pool, job, log, emMassa);
        await marcar(pool, job, {
          [FEITO]: new Date().toISOString(),
          ...(passada === null ? {} : { conversa_passada: passada }),
        });
      } catch (err) {
        log.error('AI failure not handed over, will try again', { job_id: job.id, error: mensagemDe(err) });
      }
    }
    if (emMassa) await avisoDaFalhaEmMassa(pool, organizationId, causa, log);
  }
}

async function marcar(pool: pg.Pool, job: TurnoMorto, marcas: Record<string, string>): Promise<void> {
  await pool.query(
    `update job_queue set payload = coalesce(payload, '{}'::jsonb) || $3::jsonb
      where organization_id = $1 and id = $2`,
    [job.organization_id, job.id, JSON.stringify(marcas)],
  );
}

/** Returns the conversation handed over, or null when there was nothing to hand over. */
async function tratar(pool: pg.Pool, job: TurnoMorto, log: Logger, semAviso: boolean): Promise<string | null> {
  const payload = job.payload ?? {};
  if (job.kind === 'case_reply_turn') {
    await avisarRespostaDoCasoPerdida(pool, job, log);
    return null;
  }
  if (typeof payload.conversation_id !== 'string') return null;
  const passou = await passarConversaPorFalha(
    pool,
    {
      organizationId: job.organization_id,
      contactId: job.contact_id,
      conversationId: payload.conversation_id,
    },
    log,
    { retomar: INICIO in payload, semAviso },
  );
  return passou ? payload.conversation_id : null;
}

/** The team answered a case and the answer never left: earlier AI messages do not make it delivered. */
async function avisarRespostaDoCasoPerdida(pool: pg.Pool, job: TurnoMorto, log: Logger): Promise<void> {
  const casoId = job.payload?.case_id;
  if (typeof casoId !== 'string') return;
  const { rows } = await pool.query<{ conversation_id: string | null }>(
    'select conversation_id from agent_cases where organization_id = $1 and id = $2',
    [job.organization_id, casoId],
  );
  const conversationId = rows[0]?.conversation_id;
  if (!conversationId) return;
  await registrarRetornoNaoEnviado(pool, job.organization_id, casoId, 'o turno falhou em todas as tentativas');
  const idioma = (await fatosDaOrganizacao(pool, job.organization_id, log)).idioma;
  await insertInboxItem(
    pool,
    job.organization_id,
    {
      kind: 'other',
      severity: 'critical',
      title: traduzir('A resposta da equipe a um caso não chegou ao cliente — responda pela conversa', idioma),
      body: traduzir(
        'A equipe respondeu a um caso, mas a IA falhou em todas as tentativas de levar a resposta ao cliente. Abra a conversa e responda diretamente.',
        idioma,
      ),
      refKind: 'conversation',
      refId: conversationId,
    },
    'kind_ref_e_titulo',
  );
}

/**
 * One critical notice for the whole outage. It absorbs the per-conversation notices and the
 * `job_dead` ones of the same cause.
 */
async function avisoDaFalhaEmMassa(pool: pg.Pool, organizationId: string, causa: string, log: Logger): Promise<void> {
  const { rows } = await pool.query<{ conversas: string[]; jobs: string[] }>(
    `select coalesce(array_agg(distinct payload->>'conversa_passada')
                       filter (where payload ? 'conversa_passada'), '{}') as conversas,
            coalesce(array_agg(id::text), '{}') as jobs
       from job_queue
      where organization_id = $1 and payload->>'causa_da_falha' = $2
        and (payload->>'${FEITO}')::timestamptz > now() - interval '${JANELA_DA_VARREDURA}'`,
    [organizationId, causa],
  );
  const conversas = rows[0]?.conversas ?? [];
  if (conversas.length === 0) return;
  const idioma = (await fatosDaOrganizacao(pool, organizationId, log)).idioma;
  const title = preencher(
    traduzir('A IA falhou em {n} conversas — estão na fila à espera de uma pessoa', idioma),
    { n: String(conversas.length) },
  );
  const linhaDaCausa = `${traduzir('Causa', idioma)}: ${causa}`;
  const body = `${traduzir(
    'Abra a Caixa de entrada para ver quem está à espera. Quando a falha estiver resolvida, selecione essas conversas e devolva-as à IA em lote.',
    idioma,
  )}\n${linhaDaCausa}`;
  const atualizado = await pool.query(
    `update agent_inbox_items set title = $2
      where organization_id = $1 and kind = 'handoff' and ref_id is null and status = 'open'
        and position($3 in body) > 0`,
    [organizationId, title, linhaDaCausa],
  );
  if (!atualizado.rowCount) {
    await pool.query(
      `insert into agent_inbox_items (organization_id, kind, severity, title, body)
       values ($1, 'handoff', 'critical', $2, $3)`,
      [organizationId, title, body],
    );
  }
  await pool.query(
    `update agent_inbox_items set status = 'resolved', resolved_at = now()
      where organization_id = $1 and status = 'open'
        and ((kind = 'job_dead' and ref_id::text = any($2::text[] || $3::text[]))
          or (kind = 'handoff' and ref_kind = 'conversation' and ref_id::text = any($3::text[])))`,
    [organizationId, rows[0]!.jobs, conversas],
  );
}
