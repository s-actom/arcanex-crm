/**
 * One rule for every way the AI can leave a customer without a reply. When a reply turn ends, and
 * when a reply job dies, the customer's last message is in one of three states: answered by that
 * turn, covered by an open case whose answer reaches the customer, or handed to a person. It is
 * decided here and nowhere else. A message that asks for nothing ("thank you") needs none of them.
 *
 * The queue marks a turn `dead` from two statements (`failJob` and the lease reaper) after any
 * error; the sweep finds those turns. Every dead job is marked started before the handover and done
 * after it, so a restart between the two repeats the handover.
 */
import type pg from 'pg';

import { traduzir } from '@/lib/i18n/dicionario';
import { preencher } from '@/lib/i18n/idioma-do-aviso';
import type { Idioma } from '@/lib/i18n/idiomas';
import { montarBriefingDaPassagem } from '@/lib/escalacao/briefing-da-passagem';
import { registrarPassagem, type DesfechoDoAvisoAoCliente } from '@/lib/escalacao/passagem';
import { entregarAoDonoDoHandoff } from '@/lib/escalacao/destino-do-handoff';
import { portaDaEntregaPg } from '@/lib/escalacao/destino-do-handoff-pg';
import { avisarLeadDoCrm } from '@/lib/ai/handoff/aviso-ao-lead';
import { emitAgentActivityForContact } from '@/lib/leads/agent-activity';
import { createAdminClient } from '@/lib/supabase/admin';
import { cancelPendingCronsForLead } from '../cron/scheduler';
import { insertInboxItem } from '../db/repository';
import type { Logger } from '../obs/logger';
import { fatosDaOrganizacao } from './fatos-da-organizacao';
import { casoCobreAMensagem, registrarRetornoNaoEnviado } from './human-cases';
import { performHumanHandoff } from './human-handoff';
import { MOTIVO_DO_SILENCIO_PELO_TETO } from './teto-de-respostas';

/** Counted from the death of the job: an upgrade must not reopen last month's failures. */
const JANELA_DA_VARREDURA = '24 hours';
const INICIO = 'handoff_iniciado';
const FEITO = 'handoff_por_falha';
/** More handovers than this, in ten minutes, for one organization and cause, is one outage. */
const LIMITE_DE_AVISOS_SOLTOS = 10;
const JANELA_DA_FALHA_EM_MASSA = '10 minutes';
const TITULO = 'A IA não conseguiu responder a um cliente — assuma a conversa';
const TITULO_DO_CASO = 'A resposta da equipe a um caso não chegou ao cliente — responda pela conversa';
const TITULO_EM_MASSA = 'A IA falhou em {n} conversas — estão na fila à espera de uma pessoa';
/** The mute-turn notices of a reply turn. An outage absorbs them like its own. */
export const TITULOS_DO_TURNO_MUDO = {
  truncada: 'Resposta do agente truncada — nenhuma mensagem saiu',
  semCorrecao: 'A correção automática da IA também falhou — nenhuma mensagem saiu',
} as const;
const RETORNO_DESLIGADO = 'Retorno automático desligado; estava marcado para {quando}.';
/** A backlog after an outage is handed over at this pace, not as a burst of messages. */
const PAUSA_ENTRE_PASSAGENS_MS = 1_000;
const esperar = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What makes two failures the same outage. A code, never the text of an error. */
export type CausaDaFalha = 'envio_recusado' | 'sem_resposta' | 'turno_falhou' | 'teto_de_respostas';

const NOME_DA_CAUSA: Record<CausaDaFalha, string> = {
  envio_recusado: 'O canal recusou o envio',
  sem_resposta: 'A IA terminou sem enviar resposta',
  turno_falhou: 'O atendimento automático falhou',
  teto_de_respostas: 'A conversa passou do limite de respostas automáticas',
};

export interface ConversaComFalha {
  organizationId: string;
  contactId: string;
  conversationId: string;
}

export interface OpcoesDaPassagem {
  causa: CausaDaFalha;
  /** The job that failed: it carries the marks that count an outage. */
  jobId: string;
  /** False when what failed is the delivery of a case's answer: that case covers nothing. */
  casoCobre: boolean;
  /** A previous attempt started and did not finish: what it already changed does not skip it. */
  retomar?: boolean;
  /** The live turn's sender. A dead job no longer owns a claim, so the CRM sender warns instead. */
  avisarNoTurno?: () => Promise<DesfechoDoAvisoAoCliente>;
  /** Title of this conversation's notice. */
  titulo?: string;
}

// Digits, "?" and any other symbol carry a request of their own.
const SO_CORTESIA = /^[\p{L}\p{M}\s.,!;…'’\-。！，、🙏👍❤\uFE0F😊]*$/u;
const AGRADECE = /^(obrigad[oa]|obg|valeu|grat[oa]|thanks|thank|thx|merci|gracias|🙏|teşekkürler|teşekkür|sağol|sağolun|(好的?|嗯)?(非常|太)?(谢谢|感谢|多谢)(你们?|您|啦|了)?)$/u;
const DESPEDE = /^(tchau|adeus|abraços?|bye|goodbye|adiós|chau|再见|拜拜)$/u;
const ENCHIMENTO = /^(you|muito|mto|ok|okay|beleza|blz|vocês|vc|so|much|very|beaucoup|muchas|çok|ederim|ederiz|好的|👍|❤|😊)$/u;

function semPedido(corpo: string | null, despedidaConta: boolean): boolean {
  if (corpo === null) return false;
  const texto = corpo
    .toLowerCase()
    .replace(/\u0307/g, '')
    .replace(/sağ ol/g, 'sağol')
    .replace(/até (logo|mais|amanhã)|au revoir|güle güle|hoşça kal/g, 'tchau')
    .replace(/(pela|pela sua|por sua) (ajuda|atenção)|for your help|por tu ayuda/g, ' ');
  if (!SO_CORTESIA.test(texto)) return false;
  const palavras = texto.match(/[\p{L}\p{M}]+|[🙏👍❤😊]/gu) ?? [];
  const encerra = (p: string) => AGRADECE.test(p) || (despedidaConta && DESPEDE.test(p));
  return palavras.some(encerra) && palavras.every((p) => encerra(p) || ENCHIMENTO.test(p));
}

/** A message that only thanks asks for nothing. Anything else does. */
export const soAgradece = (corpo: string | null): boolean => semPedido(corpo, false);

/**
 * Hands the conversation to a person, warning the customer first, unless a person already has it,
 * it is closed, an open case covers it or the message asks for nothing. The caller has already
 * established that no reply reached the customer.
 */
export async function passarConversaPorFalha(
  pool: pg.Pool,
  alvo: ConversaComFalha,
  log: Logger,
  opts: OpcoesDaPassagem,
): Promise<boolean> {
  // One handover per conversation at a time, so the customer is told once. Claimed in the row and
  // not with a lock, which would hold a pool connection across the whole handover. The same job
  // takes its own claim back after a crash; anyone else waits for it to expire.
  const dono = [alvo.organizationId, alvo.conversationId, opts.jobId];
  const reserva = await pool.query(
    `update conversations
        set metadata = jsonb_set(coalesce(metadata, '{}'::jsonb), '{passagem_por_falha}',
                                 jsonb_build_object('job', $3::text, 'em', now()))
      where organization_id = $1 and id = $2
        and (metadata->'passagem_por_falha' is null
          or metadata->'passagem_por_falha'->>'job' = $3::text
          or (metadata->'passagem_por_falha'->>'em')::timestamptz < now() - interval '5 minutes')`,
    dono,
  );
  if (!reserva.rowCount) return false;
  try {
    return await passarReservada(pool, alvo, log, opts);
  } finally {
    await pool.query(
      `update conversations set metadata = metadata - 'passagem_por_falha'
        where organization_id = $1 and id = $2 and metadata->'passagem_por_falha'->>'job' = $3::text`,
      dono,
    );
  }
}

async function passarReservada(
  pool: pg.Pool,
  alvo: ConversaComFalha,
  log: Logger,
  opts: OpcoesDaPassagem,
): Promise<boolean> {
  const { rows } = await pool.query<{
    status: string;
    assigned_to_user_id: string | null;
    silenciada: boolean;
    force_human: boolean;
    channel_session_id: string | null;
    avisada: boolean;
    last_handoff_reason: string | null;
  }>(
    `select c.status, c.assigned_to_user_id, ct.force_human, c.channel_session_id, c.last_handoff_reason,
            coalesce(c.bot_silenced_until > now(), false) as silenciada,
            exists (select 1 from agent_inbox_items i
                     where i.organization_id = c.organization_id and i.kind = 'handoff'
                       and i.ref_kind = 'conversation' and i.ref_id = c.id and i.status = 'open') as avisada
       from conversations c
       join contacts ct on ct.organization_id = c.organization_id and ct.id = c.contact_id
      where c.organization_id = $1 and c.id = $2 and c.contact_id = $3`,
    [alvo.organizationId, alvo.conversationId, alvo.contactId],
  );
  const c = rows[0];
  if (!c || c.assigned_to_user_id) return false;
  if (['resolved', 'closed', 'archived'].includes(c.status)) return false;
  // The reply limit pauses the conversation by itself; that pause is not a person having it.
  const pausadaPeloLimite =
    opts.causa === 'teto_de_respostas' && c.last_handoff_reason === MOTIVO_DO_SILENCIO_PELO_TETO;
  if (opts.retomar ? c.avisada : (c.silenciada && !pausadaPeloLimite) || c.force_human) return false;
  if (opts.casoCobre) {
    if (await casoCobreAMensagem(pool, alvo.organizationId, alvo.conversationId)) return false;
    if (await nadaAResponder(pool, alvo, { jobId: opts.jobId })) return false;
  }

  const { idioma, fuso } = await fatosDaOrganizacao(pool, alvo.organizationId, log);
  // Read before the handover, which disables them.
  const { rows: retornos } = await pool.query<{ next_run_at: Date }>(
    `select next_run_at from cron_jobs
      where organization_id = $1 and contact_id = $2 and enabled order by next_run_at`,
    [alvo.organizationId, alvo.contactId],
  );
  const { rows: recentes } = await pool.query<{ n: number }>(
    `select count(distinct payload->>'conversa_passada')::int as n from job_queue
      where organization_id = $1 and payload->>'causa_da_falha' = $2
        and payload->>'conversa_passada' <> $3
        and (payload->>'${FEITO}')::timestamptz > now() - interval '${JANELA_DA_FALHA_EM_MASSA}'`,
    [alvo.organizationId, opts.causa, alvo.conversationId],
  );
  const emMassa = (recentes[0]?.n ?? 0) >= LIMITE_DE_AVISOS_SOLTOS;

  // The customer is told before the handover: afterwards the send gates refuse to talk to them.
  // A channel that just refused a message is not asked again, and the team notice says so.
  const aviso: DesfechoDoAvisoAoCliente =
    opts.causa === 'envio_recusado'
      ? { avisado: false, porque: 'canal_falhou', motivoCodigo: 'falhou_no_envio' }
      : opts.avisarNoTurno
        ? await opts.avisarNoTurno()
        : await avisarSemTurno(alvo, log);

  const base = montarBriefingDaPassagem({ checkpoint: null, motivo: { codigo: 'falha_da_ia' }, idioma });
  const quando = retornos
    .map((r) => r.next_run_at.toLocaleString(idioma, { timeZone: fuso, dateStyle: 'short', timeStyle: 'short' }))
    .join(', ');
  const desligado = quando ? preencher(traduzir(RETORNO_DESLIGADO, idioma), { quando }) : null;
  const briefing = desligado ? { ...base, body: `${base.body}\n${desligado}` } : base;
  const passagem = { origem: 'runtime_nativo' as const, motivoCodigo: 'falha_da_ia' as const, briefing, idioma };

  if (emMassa) {
    await porNaFila(pool, alvo, passagem, aviso, log);
  } else {
    await performHumanHandoff(
      pool,
      { tenantId: alvo.organizationId, leadId: alvo.contactId, conversationId: alvo.conversationId },
      {
        reason: 'falha_da_ia',
        // No customer name: the notice is read by members who cannot see this conversation.
        inboxTitle: opts.titulo ?? traduzir(TITULO, idioma),
        conversationSummary: briefing.body,
        passagem,
        avisoAoLead: aviso,
        log,
      },
    );
    // The inbox line is composed from the reason alone; the follow-up is added to it here.
    if (desligado) {
      await pool.query(
        `update agent_inbox_items set body = body || ' · ' || $3
          where organization_id = $1 and kind = 'handoff' and ref_id = $2 and status = 'open'`,
        [alvo.organizationId, alvo.conversationId, desligado],
      );
    }
  }
  await marcar(pool, alvo.organizationId, opts.jobId, {
    causa_da_falha: opts.causa,
    conversa_passada: alvo.conversationId,
    [FEITO]: new Date().toISOString(),
    ...(emMassa ? { agrupar: 'sim' } : {}),
  });
  if (emMassa) await agrupar(pool, alvo.organizationId, opts.causa, log);
  return true;
}

/**
 * Every message since the last thing anyone sent is a thank-you (or, to close a conversation, a
 * goodbye). What a turn that died sent ("one moment") did not answer anything.
 */
export async function nadaAResponder(
  pool: pg.Pool,
  alvo: ConversaComFalha,
  { jobId = null, despedida = false }: { jobId?: string | null; despedida?: boolean } = {},
): Promise<boolean> {
  const { rows } = await pool.query<{ body: string | null; type: string }>(
    `select m.body, m.type from messages m
      where m.organization_id = $1 and m.conversation_id = $2 and m.direction = 'inbound'
        and m.created_at > coalesce((
          select max(o.created_at) from messages o
           where o.organization_id = $1 and o.conversation_id = $2
             and o.direction = 'outbound' and o.status <> 'failed'
             and not exists (
               select 1 from send_ledger l
                 join job_queue j on j.organization_id = l.organization_id and j.id = l.job_id
                where l.organization_id = $1 and l.crm_message_id = o.id
                  and (j.status = 'dead' or j.id = $3::uuid))), '-infinity'::timestamptz)`,
    [alvo.organizationId, alvo.conversationId, jobId],
  );
  return rows.length > 0 && rows.every((r) => r.type === 'text' && semPedido(r.body, despedida));
}

/** The CRM sender: same text, language and limits as any handover decided outside a turn. */
async function avisarSemTurno(alvo: ConversaComFalha, log: Logger): Promise<DesfechoDoAvisoAoCliente> {
  try {
    return await avisarLeadDoCrm(createAdminClient(), {
      organizationId: alvo.organizationId,
      conversationId: alvo.conversationId,
      contactId: alvo.contactId,
      reason: 'falha_da_ia',
      clienteSemResposta: true,
    });
  } catch (err) {
    log.warn('handover notice to the customer not sent', { error: mensagemDe(err) });
    return { avisado: false, porque: 'erro_no_envio' };
  }
}

/** The handover without its own notice: an outage gets one notice, and the owner still gets theirs. */
async function porNaFila(
  pool: pg.Pool,
  alvo: ConversaComFalha,
  passagem: {
    origem: 'runtime_nativo';
    motivoCodigo: 'falha_da_ia';
    briefing: ReturnType<typeof montarBriefingDaPassagem>;
  },
  aviso: DesfechoDoAvisoAoCliente,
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
    aviso: aviso.avisado
      ? { avisado: true }
      : { avisado: false, ...(aviso.motivoCodigo ? { motivo: aviso.motivoCodigo } : {}) },
    ...passagem,
  });
  if (!gravou.gravada) log.warn('handover row not recorded', { error: gravou.erro });
  // Same three steps a normal handover takes after its notice: timeline, owner, distribution.
  try {
    await emitAgentActivityForContact({
      pool,
      organizationId: alvo.organizationId,
      contactId: alvo.contactId,
      type: 'handoff_triggered',
      sourceModule: 'human-handoff',
      sourceId: alvo.conversationId,
      reason: 'Atendimento passado para uma pessoa',
      payload: { conversation_id: alvo.conversationId },
    });
    await entregarAoDonoDoHandoff(portaDaEntregaPg(pool), {
      organizationId: alvo.organizationId,
      conversationId: alvo.conversationId,
      origem: passagem.origem,
    });
    await pool.query('select public.fn_pedir_roteamento_da_conversa($1, $2)', [
      alvo.organizationId,
      alvo.conversationId,
    ]);
  } catch (err) {
    log.warn('handover queued without owner or distribution', { error: mensagemDe(err) });
  }
}

async function marcar(
  pool: pg.Pool,
  organizationId: string,
  jobId: string,
  marcas: Record<string, string>,
): Promise<void> {
  await pool.query(
    `update job_queue set payload = coalesce(payload, '{}'::jsonb) || $3::jsonb
      where organization_id = $1 and id = $2`,
    [organizationId, jobId, JSON.stringify(marcas)],
  );
}

interface TurnoMorto {
  id: string;
  organization_id: string;
  contact_id: string;
  kind: string;
  payload: Record<string, unknown> | null;
}

/** Idempotent and safe to run on every tick. Never throws. */
export async function passarFalhasDaIaParaPessoa(
  pool: pg.Pool,
  log: Logger,
  dormir: (ms: number) => Promise<void> = esperar,
): Promise<void> {
  try {
    // One sweep at a time across workers: the marks below are not a lock.
    const trava = await pool.connect();
    try {
      const { rows } = await trava.query<{ ok: boolean }>(
        `select pg_try_advisory_lock(hashtext('${FEITO}')) as ok`,
      );
      if (!rows[0]?.ok) return;
      try {
        await varrer(pool, log, dormir);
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

async function varrer(pool: pg.Pool, log: Logger, dormir: (ms: number) => Promise<void>): Promise<void> {
  const { rows } = await pool.query<TurnoMorto>(
    `select id, organization_id, contact_id, kind, payload
       from job_queue
      where status = 'dead' and kind in ('inbound_turn', 'case_reply_turn') and contact_id is not null
        and coalesce((payload->>'morto_em')::timestamptz, created_at) > now() - interval '${JANELA_DA_VARREDURA}'
        and not coalesce(payload, '{}'::jsonb) ? '${FEITO}'
      order by created_at
      limit 500`,
  );
  for (const job of rows) {
    try {
      await marcar(pool, job.organization_id, job.id, { [INICIO]: new Date().toISOString() });
      const passou = await tratar(pool, job, log);
      // Nothing to hand over is also done; a handover has already written its own, richer, mark.
      await pool.query(
        `update job_queue set payload = payload || jsonb_build_object('${FEITO}', now())
          where organization_id = $1 and id = $2 and not payload ? '${FEITO}'`,
        [job.organization_id, job.id],
      );
      if (passou) await dormir(PAUSA_ENTRE_PASSAGENS_MS);
    } catch (err) {
      log.error('AI failure not handed over, will try again', { job_id: job.id, error: mensagemDe(err) });
    }
  }
  // An outage notice that could not be written is written now.
  const { rows: pendentes } = await pool.query<{ organization_id: string; causa: CausaDaFalha }>(
    `select distinct organization_id, payload->>'causa_da_falha' as causa from job_queue
      where payload ? 'agrupar' and not payload ? 'agrupado'
        and (payload->>'${FEITO}')::timestamptz > now() - interval '${JANELA_DA_VARREDURA}'`,
  );
  for (const p of pendentes) await agrupar(pool, p.organization_id, p.causa, log);
}

async function tratar(pool: pg.Pool, job: TurnoMorto, log: Logger): Promise<boolean> {
  const payload = job.payload ?? {};
  const retomar = INICIO in payload;
  if (job.kind === 'case_reply_turn') {
    return respostaDoCasoPerdida(pool, job, log, retomar);
  }
  if (typeof payload.conversation_id !== 'string') return false;
  if (await respondidaPorOutro(pool, job.organization_id, payload.conversation_id, job.id)) return false;
  return passarConversaPorFalha(
    pool,
    {
      organizationId: job.organization_id,
      contactId: job.contact_id,
      conversationId: payload.conversation_id,
    },
    log,
    { causa: 'turno_falhou', jobId: job.id, casoCobre: true, retomar },
  );
}

/**
 * Was the customer's last message answered by someone other than the job that died: a person, or a
 * later turn. The dead job's own sends do not count ("one moment, let me check"), nor do the sends
 * of a turn that started before the message arrived, however late they left.
 */
async function respondidaPorOutro(
  pool: pg.Pool,
  organizationId: string,
  conversationId: string,
  jobId: string,
): Promise<boolean> {
  const { rows } = await pool.query<{ respondida: boolean }>(
    `select exists (
       select 1 from messages m
         join conversations c on c.organization_id = m.organization_id and c.id = m.conversation_id
        where m.organization_id = $1 and m.conversation_id = $2 and m.direction = 'outbound'
          and m.status in ('sent', 'delivered', 'read')
          and m.created_at >= coalesce(c.last_inbound_at, '-infinity'::timestamptz)
          and (m.sent_via in ('crm', 'external_device', 'user')
            or exists (select 1 from send_ledger l
                         join job_queue j on j.organization_id = l.organization_id and j.id = l.job_id
                        where l.organization_id = m.organization_id and l.crm_message_id = m.id
                          and j.id <> $3
                          and j.created_at >= coalesce(c.last_inbound_at, '-infinity'::timestamptz)))
     ) as respondida`,
    [organizationId, conversationId, jobId],
  );
  return rows[0]?.respondida === true;
}

/** The team answered a case and the answer never left: earlier AI messages do not make it delivered. */
async function respostaDoCasoPerdida(pool: pg.Pool, job: TurnoMorto, log: Logger, retomar: boolean): Promise<boolean> {
  const casoId = job.payload?.case_id;
  if (typeof casoId !== 'string') return false;
  const { rows } = await pool.query<{ conversation_id: string | null }>(
    'select conversation_id from agent_cases where organization_id = $1 and id = $2',
    [job.organization_id, casoId],
  );
  const conversationId = rows[0]?.conversation_id;
  if (!conversationId) return false;
  await registrarRetornoNaoEnviado(pool, job.organization_id, casoId, 'o turno falhou em todas as tentativas');
  const idioma = (await fatosDaOrganizacao(pool, job.organization_id, log)).idioma;
  const titulo = traduzir(TITULO_DO_CASO, idioma);
  const passou = await passarConversaPorFalha(
    pool,
    { organizationId: job.organization_id, contactId: job.contact_id, conversationId },
    log,
    { causa: 'turno_falhou', jobId: job.id, casoCobre: false, retomar, titulo },
  );
  if (passou) return true;
  // A person already has the conversation: they still need to know the answer did not leave.
  await insertInboxItem(
    pool,
    job.organization_id,
    {
      kind: 'other',
      severity: 'critical',
      title: titulo,
      body: traduzir(
        'A equipe respondeu a um caso, mas a IA falhou em todas as tentativas de levar a resposta ao cliente. Abra a conversa e responda diretamente.',
        idioma,
      ),
      refKind: 'conversation',
      refId: conversationId,
    },
    'kind_ref_e_titulo',
  );
  return false;
}

/** One critical notice for the whole outage. Never throws: the sweep repeats it until written. */
async function agrupar(pool: pg.Pool, organizationId: string, causa: CausaDaFalha, log: Logger): Promise<void> {
  try {
    await avisoDaFalhaEmMassa(pool, organizationId, causa, (await fatosDaOrganizacao(pool, organizationId, log)).idioma);
  } catch (err) {
    log.error('outage notice not written, will try again', { error: mensagemDe(err) });
  }
}

/**
 * It absorbs the failure notices of the conversations it counts, and the `job_dead` notices of
 * their jobs. Any other notice about those conversations stays.
 */
async function avisoDaFalhaEmMassa(
  pool: pg.Pool,
  organizationId: string,
  causa: CausaDaFalha,
  idioma: Idioma,
): Promise<void> {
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
  const title = preencher(traduzir(TITULO_EM_MASSA, idioma), { n: String(conversas.length) });
  const linhaDaCausa = `${traduzir('Causa', idioma)}: ${traduzir(NOME_DA_CAUSA[causa], idioma)}`;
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
        and ((kind = 'job_dead' and ref_id::text = any($2::text[]))
          or (kind in ('handoff', 'other') and ref_kind = 'conversation' and ref_id::text = any($3::text[])
              and title = any($4::text[])))`,
    [
      organizationId,
      rows[0]!.jobs,
      conversas,
      [TITULO, TITULO_DO_CASO, ...Object.values(TITULOS_DO_TURNO_MUDO)].map((t) => traduzir(t, idioma)),
    ],
  );
  await pool.query(
    `update job_queue set payload = payload || '{"agrupado":"sim"}'::jsonb
      where organization_id = $1 and id::text = any($2::text[])`,
    [organizationId, rows[0]!.jobs],
  );
}
