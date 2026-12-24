/**
 * Closes what a reply turn left open. `fecho-do-turno.ts` decides; this module calls the person:
 * the customer is warned, the conversation leaves the AI, the team gets one notice.
 *
 * Every job that owes an answer is marked when it is claimed, and the mark only leaves with a
 * decision. The worker closes its own jobs; the sweep closes the ones a crash left marked, and the
 * ones the database marks again because the channel refused later what it had accepted. Each step
 * of the handover can be repeated, so a restart between two of them loses and duplicates nothing.
 */
import type pg from 'pg';

import { traduzir } from '@/lib/i18n/dicionario';
import { preencher } from '@/lib/i18n/idioma-do-aviso';
import type { Idioma } from '@/lib/i18n/idiomas';
import { montarBriefingDaPassagem, type NaoEnviado } from '@/lib/escalacao/briefing-da-passagem';
import {
  FRASE_DO_MOTIVO,
  registrarPassagem,
  type DesfechoDoAvisoAoCliente,
  type MotivoDaPassagem,
} from '@/lib/escalacao/passagem';
import { entregarAoDonoDoHandoff } from '@/lib/escalacao/destino-do-handoff';
import { portaDaEntregaPg } from '@/lib/escalacao/destino-do-handoff-pg';
import { avisarLeadDoCrm } from '@/lib/ai/handoff/aviso-ao-lead';
import { emitAgentActivityForContact } from '@/lib/leads/agent-activity';
import { createAdminClient } from '@/lib/supabase/admin';
import { cancelPendingCronsForLead } from '../cron/scheduler';
import { acrescentarAoAvisoDaPassagem, insertInboxItem } from '../db/repository';
import type { Logger } from '../obs/logger';
import { DEVE_RESPOSTA_SQL, FECHO_PENDENTE as PENDENTE } from '../queue/queue';
import {
  avisarEquipeDaFalhaPermanenteDeEnvio,
  motivoDaRecusa,
  TITULO_DO_AVISO_DE_FALHA_PERMANENTE,
} from './falha-permanente-de-envio';
import { fatosDaOrganizacao } from './fatos-da-organizacao';
import { decidirFecho, lerFatos, PESSOA_DEVIDA, type AlvoDoFecho } from './fecho-do-turno';
import { registrarRetornoNaoEnviado } from './human-cases';
import { performHumanHandoff } from './human-handoff';
import { TITULO_DO_AVISO_DO_TETO_DE_RESPOSTAS } from './teto-de-respostas';

/** Dead turns from before the mark existed: an upgrade must not reopen last month's failures. */
const JANELA_DOS_SEM_MARCA = '24 hours';
/** How long the notice of an outage keeps counting conversations. */
const JANELA_DA_FALHA_CONTADA = '24 hours';
/** Whoever is closing a job has this long; after a crash, somebody else picks it up. */
const POSSE = '5 minutes';
const INICIO = 'handoff_iniciado';
const FEITO = 'handoff_por_falha';
/** The conversation: left by the database, with the mark, when a message this job sent fails later. */
const RECUSA_TARDIA = 'recusa_tardia';
/** More handovers than this, in ten minutes, for one organization and cause, is one outage. */
const LIMITE_DE_AVISOS_SOLTOS = 10;
const JANELA_DA_FALHA_EM_MASSA = '10 minutes';
const TITULO = 'A IA não conseguiu responder a um cliente — assuma a conversa';
const TITULO_DO_CASO = 'A resposta da equipe a um caso não chegou ao cliente — responda pela conversa';
const TITULO_EM_MASSA = 'A IA falhou em {n} conversas — estão na fila à espera de uma pessoa';
/** Notices of a mute turn written before it had a single one. An outage still absorbs them. */
const TITULOS_ANTIGOS = [
  'Resposta do agente truncada — nenhuma mensagem saiu',
  'A correção automática da IA também falhou — nenhuma mensagem saiu',
];
/** Notices of why the AI stopped in one conversation: the handover notice says it instead. */
const TITULOS_QUE_A_PASSAGEM_ABSORVE = [TITULO_DO_AVISO_DE_FALHA_PERMANENTE, TITULO_DO_AVISO_DO_TETO_DE_RESPOSTAS];
const RETORNO_DESLIGADO = 'Retorno automático desligado; estava marcado para {quando}.';
/** A backlog after an outage is handed over at this pace, not as a burst of messages. */
const PAUSA_ENTRE_PASSAGENS_MS = 1_000;
const esperar = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * What makes two failures the same outage. A code, never the text of an error. `etapa_exige_pessoa` is
 * no failure: the team's own rule takes the same way to a person, with its own reason, never grouped.
 */
export type CausaDaFalha =
  | 'envio_recusado'
  | 'sem_resposta'
  | 'turno_falhou'
  | 'teto_de_respostas'
  | 'etapa_exige_pessoa';

const NOME_DA_CAUSA: Record<CausaDaFalha, string> = {
  envio_recusado: 'O canal recusou o envio',
  sem_resposta: 'A IA terminou sem enviar resposta',
  turno_falhou: 'O atendimento automático falhou',
  teto_de_respostas: 'A conversa passou do limite de respostas automáticas',
  etapa_exige_pessoa: FRASE_DO_MOTIVO.critical_stage,
};

export interface OpcoesDaPassagem {
  causa: CausaDaFalha;
  /** The live turn's sender. A finished job no longer owns a claim, so the CRM sender warns instead. */
  avisarNoTurno?: () => Promise<DesfechoDoAvisoAoCliente>;
  /** Title of this conversation's notice. */
  titulo?: string;
  /** Why the turn ended without an answer, in the organization's language: a line of the notice. Asked for
   * after the goodbye, which may have sent what was held back. */
  detalhe?: () => string | null;
  /** What the AI wrote and the customer did not read. Only the person who opens the conversation sees it. */
  naoEnviado?: () => readonly NaoEnviado[];
}

/** `adiada`: another turn, or whoever is closing this conversation right now, has it. */
export type DesfechoDaPassagem = 'fechada' | 'adiada' | 'com_pessoa';

/** Decides how the conversation closes and, when nobody else will answer, hands it to a person. */
export async function passarConversaPorFalha(
  pool: pg.Pool,
  alvo: AlvoDoFecho,
  log: Logger,
  opts: OpcoesDaPassagem,
): Promise<DesfechoDaPassagem> {
  const antes = await decidir(pool, alvo);
  if (antes.fatos?.comPessoa) await fecharJobDead(pool, alvo);
  if (antes.fecho !== 'pessoa' && !antes.aMeio) return antes.fecho === 'adiar' ? 'adiada' : 'fechada';
  // One handover per conversation at a time, so the customer is told once. Claimed in the row and
  // not with a lock, which would hold a pool connection across the whole handover. The same job
  // takes its own claim back after a crash; anyone else waits for it to expire.
  const dono = [alvo.organizationId, alvo.conversationId, alvo.jobId];
  const reserva = await pool.query(
    `update conversations
        set metadata = jsonb_set(coalesce(metadata, '{}'::jsonb), '{passagem_por_falha}',
                                 jsonb_build_object('job', $3::text, 'em', now()))
      where organization_id = $1 and id = $2
        and (metadata->'passagem_por_falha' is null
          or metadata->'passagem_por_falha'->>'job' = $3::text
          or (metadata->'passagem_por_falha'->>'em')::timestamptz < now() - interval '${POSSE}')`,
    dono,
  );
  if (!reserva.rowCount) return 'adiada';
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

async function decidir(pool: pg.Pool, alvo: AlvoDoFecho) {
  const fatos = await lerFatos(pool, alvo);
  const { rows } = await pool.query<{ payload: Record<string, unknown> | null }>(
    'select payload from job_queue where organization_id = $1 and id = $2',
    [alvo.organizationId, alvo.jobId],
  );
  const payload = rows[0]?.payload ?? {};
  return {
    fatos,
    payload,
    /** This job started the handover and did not finish it: the steps after the notice are missing. */
    aMeio: INICIO in payload && !(FEITO in payload) && fatos?.comPessoa === true,
    fecho: fatos ? decidirFecho({ ...fatos, iaPodeResponder: false }) : ('fechar' as const),
  };
}

async function passarReservada(
  pool: pg.Pool,
  alvo: AlvoDoFecho,
  log: Logger,
  opts: OpcoesDaPassagem,
): Promise<DesfechoDaPassagem> {
  // Read again under the claim: a person may have taken it, or answered, while we waited.
  const { fatos, payload, aMeio, fecho } = await decidir(pool, alvo);
  if (!fatos || (fecho !== 'pessoa' && !aMeio)) return fecho === 'adiar' ? 'adiada' : 'fechada';

  const { idioma, fuso } = await fatosDaOrganizacao(pool, alvo.organizationId, log);
  // Read from the message, so that the sweep after a crash says the same as the live turn.
  const recusa = await motivoDaRecusa(pool, alvo, idioma);
  const causa: CausaDaFalha = recusa ? 'envio_recusado' : opts.causa;
  const daEtapa = causa === 'etapa_exige_pessoa';
  const motivoCodigo: MotivoDaPassagem = daEtapa ? 'critical_stage' : 'falha_da_ia';
  const detalhes = () => [opts.detalhe?.(), recusa];
  // Read before the handover, which disables them, and kept for the attempt after a crash.
  let desligado = typeof payload.retornos_desligados === 'string' ? payload.retornos_desligados : null;
  if (!(INICIO in payload)) {
    const { rows: retornos } = await pool.query<{ next_run_at: Date }>(
      `select next_run_at from cron_jobs
        where organization_id = $1 and contact_id = $2 and enabled order by next_run_at`,
      [alvo.organizationId, alvo.contactId],
    );
    const quando = retornos
      .map((r) => r.next_run_at.toLocaleString(idioma, { timeZone: fuso, dateStyle: 'short', timeStyle: 'short' }))
      .join(', ');
    desligado = quando ? preencher(traduzir(RETORNO_DESLIGADO, idioma), { quando }) : null;
    await marcar(pool, alvo.organizationId, alvo.jobId, {
      [INICIO]: new Date().toISOString(),
      ...(desligado ? { retornos_desligados: desligado } : {}),
    });
  }
  const { rows: recentes } = await pool.query<{ n: number }>(
    `select count(distinct payload->>'conversa_passada')::int as n from job_queue
      where organization_id = $1 and payload->>'causa_da_falha' = $2
        and payload->>'conversa_passada' <> $3
        and (payload->>'${FEITO}')::timestamptz > now() - interval '${JANELA_DA_FALHA_EM_MASSA}'`,
    [alvo.organizationId, causa, alvo.conversationId],
  );
  const emMassa = !daEtapa && (recentes[0]?.n ?? 0) >= LIMITE_DE_AVISOS_SOLTOS;

  if (!aMeio) {
    // The customer is told before the handover: afterwards the send gates refuse to talk to them.
    // A channel that just refused a message is not asked again, and the team notice says so.
    // Where a person approves every message, this one is not sent either.
    const aviso: DesfechoDoAvisoAoCliente = fatos.assistido
      ? { avisado: false, porque: 'modo_assistido' }
      : causa === 'envio_recusado'
        ? { avisado: false, porque: 'canal_falhou', motivoCodigo: 'falhou_no_envio' }
        : opts.avisarNoTurno
          ? await opts.avisarNoTurno()
          : await avisarSemTurno(alvo, log);

    const base = montarBriefingDaPassagem({ checkpoint: null, motivo: { codigo: motivoCodigo }, naoEnviado: opts.naoEnviado?.() ?? [], idioma });
    const linhas = [base.body, ...detalhes(), desligado].filter(Boolean);
    const passagem = {
      origem: 'runtime_nativo' as const,
      motivoCodigo,
      briefing: { ...base, body: linhas.join('\n') },
      idioma,
      // The previous attempt may have written its row and died before the notice.
      jaRegistrada: INICIO in payload && (await passagemJaGravada(pool, alvo, motivoCodigo, payload[INICIO])),
    };
    if (emMassa) {
      await porNaFila(pool, alvo, passagem, aviso, log);
    } else {
      await performHumanHandoff(
        pool,
        { tenantId: alvo.organizationId, leadId: alvo.contactId, conversationId: alvo.conversationId },
        {
          reason: motivoCodigo,
          // No customer name: the notice is read by members who cannot see this conversation.
          inboxTitle: opts.titulo ?? traduzir(daEtapa ? NOME_DA_CAUSA[causa] : TITULO, idioma),
          conversationSummary: passagem.briefing.body,
          passagem,
          avisoAoLead: aviso,
          log,
        },
      );
    }
  } else {
    await entregarADistribuicao(pool, alvo, log);
  }
  await umSoAviso(pool, alvo, [...detalhes(), desligado]);
  await marcar(pool, alvo.organizationId, alvo.jobId, {
    causa_da_falha: causa,
    conversa_passada: alvo.conversationId,
    [FEITO]: new Date().toISOString(),
    ...(emMassa ? { agrupar: 'sim' } : {}),
  });
  if (emMassa) await agrupar(pool, alvo.organizationId, causa, log);
  return 'com_pessoa';
}

/** A conversation with an open handover notice does not need the one of its dead job. */
async function fecharJobDead(pool: pg.Pool, alvo: AlvoDoFecho): Promise<void> {
  await pool.query(
    `update agent_inbox_items set status = 'resolved', resolved_at = now()
      where organization_id = $1 and kind = 'job_dead' and ref_id = $3 and status = 'open'
        and exists (select 1 from agent_inbox_items h
                     where h.organization_id = $1 and h.kind = 'handoff' and h.ref_id = $2 and h.status = 'open')`,
    [alvo.organizationId, alvo.conversationId, alvo.jobId],
  );
}

async function passagemJaGravada(
  pool: pg.Pool,
  alvo: AlvoDoFecho,
  motivo: MotivoDaPassagem,
  desde: unknown,
): Promise<boolean> {
  const { rows } = await pool.query<{ ha: boolean }>(
    `select exists (select 1 from passagens_de_atendimento
                     where organization_id = $1 and conversation_id = $2 and motivo_codigo = $3
                       and criado_em >= $4::timestamptz - interval '1 minute') as ha`,
    [alvo.organizationId, alvo.conversationId, motivo, String(desde)],
  );
  return rows[0]?.ha === true;
}

/**
 * The handover notice says it all: what it is composed from does not reach its line in the inbox, so
 * the reason and the follow-up are added to it, and so is what a smaller notice of the same stop had
 * to say. The smaller notices and the one of the dead job close; the one that says a customer waits
 * for a person is closed by the database when the AI is silenced.
 */
async function umSoAviso(pool: pg.Pool, alvo: AlvoDoFecho, linhas: Array<string | null | undefined>): Promise<void> {
  const { rows: menores } = await pool.query<{ id: string; body: string | null }>(
    `select id, body from agent_inbox_items
      where organization_id = $1 and kind = 'other' and ref_kind = 'conversation' and ref_id = $2
        and status = 'open' and title = any($3::text[])`,
    [alvo.organizationId, alvo.conversationId, TITULOS_QUE_A_PASSAGEM_ABSORVE],
  );
  for (const linha of [...linhas, ...menores.map((m) => m.body)]) {
    if (linha) await acrescentarAoAvisoDaPassagem(pool, alvo.organizationId, alvo.conversationId, linha);
  }
  await pool.query(
    `update agent_inbox_items set status = 'resolved', resolved_at = now()
      where organization_id = $1 and id = any($2::uuid[]) and status = 'open'`,
    [alvo.organizationId, menores.map((m) => m.id)],
  );
  await fecharJobDead(pool, alvo);
}

/** The CRM sender: same text, language and limits as any handover decided outside a turn. */
async function avisarSemTurno(
  alvo: AlvoDoFecho,
  log: Logger,
  { soEspera = false } = {},
): Promise<DesfechoDoAvisoAoCliente> {
  try {
    return await avisarLeadDoCrm(createAdminClient(), {
      organizationId: alvo.organizationId,
      conversationId: alvo.conversationId,
      contactId: alvo.contactId,
      reason: soEspera ? 'resposta_em_espera' : 'falha_da_ia',
      clienteSemResposta: true,
      soEspera,
    });
  } catch (err) {
    log.warn('handover notice to the customer not sent', { error: mensagemDe(err) });
    return { avisado: false, porque: 'erro_no_envio' };
  }
}

/**
 * The reply will take hours (the AI provider has no credit): the customer is told once, and that same
 * notice stands if the wait ends in a handover. Who asked for nothing is not told. Never throws.
 */
export async function avisarClienteDaEspera(
  pool: pg.Pool,
  job: { id: string; organization_id: string; contact_id: string | null; payload: Record<string, unknown> },
  log: Logger,
): Promise<void> {
  const conversationId = job.payload.conversation_id;
  if (job.contact_id === null || typeof conversationId !== 'string') return;
  const alvo = { organizationId: job.organization_id, contactId: job.contact_id, conversationId, jobId: job.id };
  try {
    const fatos = await lerFatos(pool, alvo);
    if (!fatos || fatos.assistido || decidirFecho({ ...fatos, iaPodeResponder: false }) !== 'pessoa') return;
    await avisarSemTurno(alvo, log, { soEspera: true });
  } catch (err) {
    log.error('customer not told that the reply is late', { job_id: job.id, error: mensagemDe(err) });
  }
}

/** The handover without its own notice: an outage gets one notice, and the owner still gets theirs. */
async function porNaFila(
  pool: pg.Pool,
  alvo: AlvoDoFecho,
  passagem: {
    origem: 'runtime_nativo';
    motivoCodigo: MotivoDaPassagem;
    briefing: ReturnType<typeof montarBriefingDaPassagem>;
    jaRegistrada: boolean;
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
  if (!passagem.jaRegistrada) {
    const { origem, motivoCodigo, briefing } = passagem;
    const gravou = await registrarPassagem(pool, {
      organizationId: alvo.organizationId,
      contactId: alvo.contactId,
      conversationId: alvo.conversationId,
      casoId: null,
      motor: 'engine',
      aviso: aviso.avisado
        ? { avisado: true }
        : { avisado: false, ...(aviso.motivoCodigo ? { motivo: aviso.motivoCodigo } : {}) },
      origem,
      motivoCodigo,
      briefing,
    });
    if (!gravou.gravada) log.warn('handover row not recorded', { error: gravou.erro });
  }
  // Its notice is the outage's, so the conversation itself says that a person has it.
  await pool.query(
    `update conversations set metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('passada_em_grupo', now())
      where organization_id = $1 and id = $2`,
    [alvo.organizationId, alvo.conversationId],
  );
  await entregarADistribuicao(pool, alvo, log);
}

/** The three steps a handover takes after its notice: timeline, owner, distribution. */
async function entregarADistribuicao(pool: pg.Pool, alvo: AlvoDoFecho, log: Logger): Promise<void> {
  try {
    const { rows } = await pool.query<{ ha: boolean }>(
      `select exists (select 1 from crm_lead_activities
                       where organization_id = $1 and contact_id = $2 and type = 'handoff_triggered'
                         and source_id = $3 and created_at > now() - interval '1 hour') as ha`,
      [alvo.organizationId, alvo.contactId, alvo.conversationId],
    );
    if (!rows[0]?.ha) {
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
    }
    await entregarAoDonoDoHandoff(portaDaEntregaPg(pool), {
      organizationId: alvo.organizationId,
      conversationId: alvo.conversationId,
      origem: 'runtime_nativo',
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

interface TurnoTerminado {
  id: string;
  organization_id: string;
  contact_id: string;
  kind: string;
  status: string;
  last_error: string | null;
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
  await pool.query(
    `update job_queue j set payload = coalesce(payload, '{}'::jsonb) || '{"${PENDENTE}": "-infinity"}'
      where status = 'dead' and contact_id is not null and ${DEVE_RESPOSTA_SQL('j')}
        and coalesce((payload->>'morto_em')::timestamptz, created_at) > now() - interval '${JANELA_DOS_SEM_MARCA}'
        and not coalesce(payload, '{}'::jsonb) ?| array['${FEITO}', '${PENDENTE}']`,
  );
  const { rows } = await pool.query<{ id: string }>(
    `select id from job_queue
      where payload ? '${PENDENTE}' and status in ('done', 'failed', 'dead')
        and (payload->>'${PENDENTE}')::timestamptz <= now()
      order by created_at limit 500`,
  );
  for (const { id } of rows) {
    if ((await fecharTurno(pool, id, log)) === 'com_pessoa') await dormir(PAUSA_ENTRE_PASSAGENS_MS);
  }
  // An outage notice that could not be written is written now.
  const { rows: pendentes } = await pool.query<{ organization_id: string; causa: CausaDaFalha }>(
    `select distinct organization_id, payload->>'causa_da_falha' as causa from job_queue
      where payload ? 'agrupar' and not payload ? 'agrupado'
        and (payload->>'${FEITO}')::timestamptz > now() - interval '${JANELA_DA_FALHA_CONTADA}'`,
  );
  for (const p of pendentes) await agrupar(pool, p.organization_id, p.causa, log);
}

/**
 * Closes one job that ended, if it still owes a decision. The mark is taken before and given back
 * when nothing was decided, so the worker and the sweep never close the same job at once. Never throws.
 */
export async function fecharTurno(pool: pg.Pool, jobId: string, log: Logger): Promise<DesfechoDaPassagem | null> {
  let tomado = false;
  try {
    const { rows } = await pool.query<TurnoTerminado>(
      `update job_queue
          set payload = payload || jsonb_build_object('${PENDENTE}', now() + interval '${POSSE}',
                                                      'fecho_desde', coalesce(payload->'fecho_desde', to_jsonb(now())))
        where id = $1 and status in ('done', 'failed', 'dead') and (payload->>'${PENDENTE}')::timestamptz <= now()
        returning id, organization_id, contact_id, kind, status, last_error, payload`,
      [jobId],
    );
    const job = rows[0];
    if (!job) return null;
    tomado = true;
    const desfecho = await tratar(pool, job, log);
    // Only the mark taken above: a refusal that arrived meanwhile left its own, still to be read.
    await pool.query(
      desfecho === 'adiada'
        ? `update job_queue set payload = payload || jsonb_build_object('${PENDENTE}', now())
            where id = $1 and payload->>'${PENDENTE}' = $2`
        : `update job_queue
              set payload = (payload - '${PENDENTE}' - 'fecho_desde' - '${RECUSA_TARDIA}' - '${PESSOA_DEVIDA}')
                || case when status = 'dead' and not payload ? '${FEITO}'
                        then jsonb_build_object('${FEITO}', now()) else '{}'::jsonb end
            where id = $1 and payload->>'${PENDENTE}' = $2`,
      [jobId, job.payload?.[PENDENTE]],
    );
    return desfecho;
  } catch (err) {
    log.error('turn not closed, will try again', { job_id: jobId, error: mensagemDe(err) });
    if (tomado) {
      await pool
        .query(`update job_queue set payload = payload || jsonb_build_object('${PENDENTE}', now()) where id = $1`, [jobId])
        .catch(() => undefined); // the mark expires by itself
    }
    return null;
  }
}

async function tratar(pool: pg.Pool, job: TurnoTerminado, log: Logger): Promise<DesfechoDaPassagem> {
  const conversationId =
    job.kind === 'case_reply_turn'
      ? await conversaDoCaso(pool, job)
      : (job.payload?.conversation_id ?? job.payload?.[RECUSA_TARDIA]);
  if (typeof conversationId !== 'string') return 'fechada';
  // The service it was promised in is over. The team was told with the discard itself.
  if (job.kind === 'followup_turn' && job.last_error === 'service_boundary_stale') return 'fechada';
  const alvo = {
    organizationId: job.organization_id,
    contactId: job.contact_id,
    conversationId,
    jobId: job.id,
  };
  const causa = job.status === 'done' ? 'sem_resposta' : 'turno_falhou';
  const desfecho =
    job.kind === 'case_reply_turn'
      ? await respostaDoCaso(pool, job, alvo, causa, log)
      : await passarConversaPorFalha(pool, alvo, log, { causa });
  // Nothing else is owed, but part of what the customer was told never arrived.
  if (desfecho === 'fechada' && RECUSA_TARDIA in (job.payload ?? {}) && (await lerFatos(pool, alvo))?.recusaPorAvisar) {
    await avisarEquipeDaFalhaPermanenteDeEnvio(pool, { ...alvo, log });
  }
  return desfecho;
}

async function conversaDoCaso(pool: pg.Pool, job: TurnoTerminado): Promise<string | null> {
  if (typeof job.payload?.case_id !== 'string') return null;
  const { rows } = await pool.query<{ conversation_id: string | null }>(
    'select conversation_id from agent_cases where organization_id = $1 and id = $2',
    [job.organization_id, job.payload.case_id],
  );
  return rows[0]?.conversation_id ?? null;
}

/** The team answered a case and the answer never left: earlier AI messages do not make it delivered. */
async function respostaDoCaso(
  pool: pg.Pool,
  job: TurnoTerminado,
  alvo: AlvoDoFecho,
  causa: CausaDaFalha,
  log: Logger,
): Promise<DesfechoDaPassagem> {
  const fatos = await lerFatos(pool, alvo);
  if (!fatos || fatos.proibido || fatos.pendentes.length === 0) return 'fechada';
  const perdida = job.status === 'dead';
  if (perdida) {
    await registrarRetornoNaoEnviado(
      pool,
      alvo.organizationId,
      String(job.payload?.case_id),
      'o turno falhou em todas as tentativas',
    );
  }
  const idioma = (await fatosDaOrganizacao(pool, alvo.organizationId, log)).idioma;
  const titulo = traduzir(TITULO_DO_CASO, idioma);
  const desfecho = await passarConversaPorFalha(pool, alvo, log, { causa, titulo });
  if (desfecho !== 'fechada' || !perdida) return desfecho;
  // A person already has the conversation: they still need to know the answer did not leave.
  await insertInboxItem(
    pool,
    alvo.organizationId,
    {
      kind: 'other',
      severity: 'critical',
      title: titulo,
      body: traduzir(
        'A equipe respondeu a um caso, mas a IA falhou em todas as tentativas de levar a resposta ao cliente. Abra a conversa e responda diretamente.',
        idioma,
      ),
      refKind: 'conversation',
      refId: alvo.conversationId,
    },
    'kind_ref_e_titulo',
  );
  return 'fechada';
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
        and (payload->>'${FEITO}')::timestamptz > now() - interval '${JANELA_DA_FALHA_CONTADA}'`,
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
      [TITULO, TITULO_DO_CASO, ...TITULOS_ANTIGOS].map((t) => traduzir(t, idioma)),
    ],
  );
  await pool.query(
    `update job_queue set payload = payload || '{"agrupado":"sim"}'::jsonb
      where organization_id = $1 and id::text = any($2::text[])`,
    [organizationId, rows[0]!.jobs],
  );
}
