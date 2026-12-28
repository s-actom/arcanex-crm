/**
 * How a reply turn may end. The customer's last message is answered, needs no answer, is covered by
 * a case, will be read by another turn, or a person knows about it. There is no other way out, and
 * the decision is taken here, from what is in the database, never from what the turn believes.
 */
import { sqlContatoInterno } from '@/lib/contacts/tags-internas';

import { VETOS_IRREVOGAVEIS } from '../guardrails/before-send';
import { FECHO_PENDENTE, jobNaoRetidoSql, type Queryable } from '../queue/queue';
import { nadaPedido, type MensagemDoCliente } from './cortesia';
import { RECUSADA_DEPOIS_SQL } from './falha-permanente-de-envio';
import { casoCobreAMensagem } from './human-cases';
import { CODIGO_DO_TETO_DE_RESPOSTAS } from './teto-de-respostas';

/** Waiting for another turn is not a way out: past this, a person is called. */
export const PRAZO_DO_ADIAMENTO = '30 minutes';
/** Forced replies to one conversation, per hour. Two robots must not keep each other going. */
const CORRECOES_POR_HORA = 2;

export interface FatosDoFecho {
  /** Blocked, anonymized, internal, or a rule of this turn that silences: nothing is ever sent. */
  proibido: boolean;
  /**
   * Closed, owned by somebody, or with an open handover notice. A pause is not a person, unless it
   * was already there when this turn started: then it is the team's, and not what a crash left.
   */
  comPessoa: boolean;
  /** What the customer wrote since our last complete answer. */
  pendentes: readonly MensagemDoCliente[];
  /** What we said since the customer's previous message, our own notices left out. */
  ditas: readonly string[];
  /** Another turn of this conversation will read these messages, and it is not late. */
  outroTurno: boolean;
  casoCobre: boolean;
  /** Assisted mode: a draft for this message is with the team. */
  rascunho: boolean;
  /** The company's own settings left this conversation out, already when the message arrived. */
  foraPorConfiguracao: boolean;
  /** The AI is up, allowed to send by itself, and was not asked to correct itself yet. */
  iaPodeResponder: boolean;
}

export type Fecho = 'fechar' | 'adiar' | 'responder' | 'pessoa';

/** The order is the rule: who may not be written to first, what the AI can still do last. */
export function decidirFecho(f: FatosDoFecho): Fecho {
  if (f.proibido || f.comPessoa || f.pendentes.length === 0) return 'fechar';
  if (f.outroTurno) return 'adiar';
  if (f.casoCobre || f.rascunho || f.foraPorConfiguracao) return 'fechar';
  if (nadaPedido(f.pendentes, f.ditas)) return 'fechar';
  return f.iaPodeResponder ? 'responder' : 'pessoa';
}

/** On a job: the attempt that did not run because the conversation was paused. */
const SALTADO_PELA_PAUSA = 'saltado_pela_pausa';

/**
 * On a job: a person is owed, whatever else was answered. An instant, from which an answer of another turn
 * settles it: the promise was held back, the customer never read it, and that turn read their message.
 * `infinity` once a goodbye starts: the customer was told, and only a person settles that.
 */
export const PESSOA_DEVIDA = 'pessoa_devida';

/** The job is closed even if nobody was waiting for it (a follow-up that promised nothing). */
const COM_FECHO = `'{"${FECHO_PENDENTE}": "-infinity"}'::jsonb || payload`;

/** `null`: the model wrote it again, promising nobody. A goodbye that started stays. */
export async function marcarPessoaDevida(
  db: Queryable,
  job: { id: string; organization_id: string },
  porque: 'retida' | 'despedida' | null,
): Promise<void> {
  await db.query(
    `update job_queue
        set payload = case $3 when 'retida' then ${COM_FECHO} || jsonb_build_object('${PESSOA_DEVIDA}', now())
                              when 'despedida' then ${COM_FECHO} || '{"${PESSOA_DEVIDA}": "infinity"}'::jsonb
                              else payload - '${PESSOA_DEVIDA}' end
      where organization_id = $1 and id = $2 and payload->>'${PESSOA_DEVIDA}' is distinct from 'infinity'`,
    [job.organization_id, job.id, porque ?? 'nada'],
  );
}

/** The vetoes that mean silence. The reply limit and a person's leftover flag mean the opposite. */
const vetosQueCalam = (): string[] =>
  [...VETOS_IRREVOGAVEIS].filter((v) => v !== CODIGO_DO_TETO_DE_RESPOSTAS && v !== 'atendimento_com_humano');

/** An agent that only drafts can serve this channel. */
export const HA_ASSISTIDO_NO_CANAL_SQL = (organizacao: string, canal: string): string =>
  `exists (select 1 from ai_agents a
     join ai_agent_versions v on v.organization_id = a.organization_id and v.id = a.published_version_id
    where a.organization_id = ${organizacao} and a.archived_at is null and a.operation_mode = 'assisted'
      and v.status = 'published'
      and (v.channel_session_id = ${canal} or exists (
        select 1 from ai_routers r
         where r.organization_id = a.organization_id and r.channel_session_id = ${canal} and r.is_active
           and (r.fallback_agent_id = a.id or exists (
             select 1 from ai_router_members m
              where m.organization_id = r.organization_id and m.router_id = r.id and m.agent_id = a.id)))))`;

export interface AlvoDoFecho {
  organizationId: string;
  contactId: string;
  conversationId: string;
  jobId: string;
}

export interface FatosLidos extends Omit<FatosDoFecho, 'iaPodeResponder'> {
  /** Whoever serves this conversation only drafts: the customer is written to by a person. */
  assistido: boolean;
  /** The AI may still be asked, in this conversation, to answer what it left unanswered. */
  podeCorrigir: boolean;
  /**
   * Something this turn sent was refused after it ended, no later answer makes up for it, and nobody
   * has the conversation open. Even if nothing else is owed, the team is told.
   */
  recusaPorAvisar: boolean;
}

/**
 * Null when the conversation is gone. `iaPodeResponder` is the caller's: only a live turn knows.
 *
 * A message of ours is a complete answer when a person wrote it, or when it is the last one of a
 * reply turn that did not die, does not only promise one, and was not cut by the reply limit. It
 * answers what that turn had read, not what arrived meanwhile. Notices, automations and follow-ups
 * answer nothing.
 */
export async function lerFatos(
  db: Queryable,
  alvo: AlvoDoFecho,
): Promise<FatosLidos | null> {
  const { rows } = await db.query<{
    proibido: boolean;
    com_pessoa: boolean;
    pendentes: MensagemDoCliente[] | null;
    ditas: string[] | null;
    outro_turno: boolean;
    rascunho: boolean;
    assistido: boolean;
    fora: boolean;
    correcoes: number;
    tipo: string;
    este_respondeu: boolean;
    encerrada: boolean;
    recusada: boolean;
    pessoa_devida: string | null;
  }>(
    `with este as (
       select id, kind, payload, created_at, attempts,
              coalesce((payload->>'fecho_desde')::timestamptz, now()) > now() - interval '${PRAZO_DO_ADIAMENTO}' as no_prazo
         from job_queue where organization_id = $1 and id = $4
     ), ditos as (
       select o.body, o.created_at, o.sent_via, o.metadata, l.job_id, q.id is null as sem_trabalho,
              q.kind, q.status, coalesce((q.payload->>'ultima_inbound_vista_em')::timestamptz, q.created_at) as leu_ate,
              -- "I will tell you tomorrow", with the return scheduled, is owed by that return.
              coalesce(o.metadata ? 'so_espera', false) and not exists (
                select 1 from cron_jobs r
                 where r.organization_id = $1 and r.contact_id = $3 and r.job_kind = 'followup_turn'
                   and r.payload ? 'promised_at' and r.cancelled_at is null
                   and r.created_at between o.created_at - interval '10 minutes' and o.created_at + interval '10 minutes'
              ) as so_espera,
              row_number() over (partition by l.job_id order by o.created_at desc, l.seq desc) as da_ultima
         from messages o
         left join send_ledger l on l.organization_id = o.organization_id and l.crm_message_id = o.id
         left join job_queue q on q.organization_id = l.organization_id and q.id = l.job_id
        where o.organization_id = $1 and o.conversation_id = $2 and o.direction = 'outbound'
          and o.status <> 'failed' and not coalesce(o.metadata ? 'aviso_de_escalacao', false)
        order by o.created_at desc limit 200
     ), completas as (
       select job_id, created_at,
              case when sent_via in ('user', 'crm', 'external_device') or sem_trabalho then created_at else leu_ate end as ate
         from ditos d
        where sent_via in ('user', 'crm', 'external_device')
           -- The queue forgets old jobs. A recent message with no job behind it says nothing.
           or (sent_via = 'ai' and sem_trabalho and created_at < now() - interval '1 day')
           or (kind in ('inbound_turn', 'case_reply_turn', 'approved_reply') and status <> 'dead'
               and da_ultima = 1 and not so_espera
               and not exists (
                 select 1 from before_send_traces b
                  where b.organization_id = $1 and b.job_id = d.job_id
                    and b.vetoed_code = $5 and b.created_at > d.created_at))
     ), recebidas as (
       select type, body, created_at,
              created_at > coalesce((select max(ate) from completas), '-infinity'::timestamptz) as pendente
         from messages
        where organization_id = $1 and conversation_id = $2 and direction = 'inbound'
          and type not in ('reaction', 'system')
        order by created_at desc limit 100
     )
     select ct.is_blocked or ct.is_anonymized or coalesce(ct.is_personal, false) or ${sqlContatoInterno('ct')}
              or exists (select 1 from before_send_traces b
                          where b.organization_id = $1 and b.job_id = $4 and b.vetoed_code = any($6::text[])) as proibido,
            c.status in ('resolved', 'closed', 'archived') as encerrada,
            c.assigned_to_user_id is not null
              or (coalesce(c.metadata ? 'passada_em_grupo', false) and coalesce(c.bot_silenced_until > now(), false))
              or coalesce((e.payload->>'${SALTADO_PELA_PAUSA}')::int = e.attempts, false)
              or exists (select 1 from agent_inbox_items i
                          where i.organization_id = $1 and i.kind = 'handoff' and i.ref_kind = 'conversation'
                            and i.ref_id = c.id and i.status = 'open') as com_pessoa,
            exists (select 1 from send_ledger l
                      join messages m on m.organization_id = l.organization_id and m.id = l.crm_message_id
                     where l.organization_id = $1 and l.job_id = $4 and ${RECUSADA_DEPOIS_SQL('l', 'm')}
                       and not coalesce(m.metadata ? 'aviso_de_escalacao', false)
                       and not exists (select 1 from completas k
                                        where k.job_id is distinct from $4 and k.created_at > m.created_at)) as recusada,
            (select jsonb_agg(jsonb_build_object('type', type, 'body', body) order by created_at)
               from recebidas where pendente) as pendentes,
            -- What the model says is a question is one, whatever words it used.
            (select array_agg(coalesce(body, '') || case when metadata ? 'convite' and body !~ '[?？]' then '?' else '' end
                              order by created_at) from ditos
              where created_at > coalesce((select max(created_at) from recebidas where not pendente), '-infinity'::timestamptz)
            ) as ditas,
            e.no_prazo and (
              exists (select 1 from job_queue o
                       where o.organization_id = $1 and o.kind = 'inbound_turn' and o.id <> $4
                         and o.status in ('pending', 'running') and ${jobNaoRetidoSql('o')}
                         and o.payload->>'conversation_id' = $2::text)
              or exists (select 1 from event_log v
                          where v.organization_id = $1 and v.event_type = 'ai_agent.dispatch_requested'
                            and v.status in ('pending', 'processing') and v.payload->>'conversation_id' = $2::text)
            ) as outro_turno,
            exists (select 1 from ai_reply_drafts r
                     where r.organization_id = $1 and r.conversation_id = $2
                       and r.status in ('pending', 'approved', 'sending', 'sent', 'dismissed')
                       and r.id::text is distinct from e.payload->>'draft_id'
                       and r.created_at >= (select max(created_at) from recebidas)) as rascunho,
            coalesce((select a.operation_mode = 'assisted' from ai_agents a
                       where a.organization_id = $1 and a.id = c.active_ai_agent_id),
                     ${HA_ASSISTIDO_NO_CANAL_SQL('$1', 'c.channel_session_id')}) as assistido,
            coalesce((e.payload->>'fora_por_configuracao')::timestamptz
                     <= (select min(created_at) from recebidas where pendente), false) as fora,
            (select count(*)::int from job_queue k
              where k.organization_id = $1 and k.contact_id = $3 and k.payload ? 'corrigiu_em'
                and k.payload->>'conversation_id' = $2::text and k.id <> $4
                and k.created_at > now() - interval '1 hour')
              + case when e.payload ? 'corrigiu_em' then ${CORRECOES_POR_HORA} else 0 end as correcoes,
            e.kind as tipo,
            case when not exists (
              select 1 from completas k
               where k.job_id is distinct from $4 and k.created_at > (e.payload->>'${PESSOA_DEVIDA}')::timestamptz
            ) then e.payload->>'${PESSOA_DEVIDA}' end as pessoa_devida,
            exists (select 1 from completas where job_id = $4 or created_at >= e.created_at)
              -- A promised return answers what it promised, and nothing else.
              or exists (select 1 from ditos where job_id = $4 and da_ultima = 1 and kind = 'followup_turn' and not so_espera)
              -- The customer came back before the promised time, and that was answered.
              or exists (select 1 from recebidas
                          where not pendente and created_at > (e.payload->>'agendado_em')::timestamptz) as este_respondeu
       from conversations c
       join contacts ct on ct.organization_id = c.organization_id and ct.id = c.contact_id
       join este e on true
      where c.organization_id = $1 and c.id = $2 and c.contact_id = $3`,
    [alvo.organizationId, alvo.conversationId, alvo.contactId, alvo.jobId, CODIGO_DO_TETO_DE_RESPOSTAS, vetosQueCalam()],
  );
  const r = rows[0];
  if (!r) return null;
  // A team answer to a case, or a promised return, is owed whatever the customer wrote last.
  const devida = r.tipo !== 'inbound_turn';
  return {
    proibido: r.proibido,
    comPessoa: r.encerrada || r.com_pessoa,
    pendentes: [
      ...(devida ? (r.este_respondeu ? [] : [{ type: r.tipo, body: null }]) : (r.pendentes ?? [])),
      ...(r.pessoa_devida !== null ? [{ type: PESSOA_DEVIDA, body: null }] : []),
    ],
    ditas: r.ditas ?? [],
    outroTurno: !devida && r.outro_turno,
    casoCobre: r.tipo !== 'case_reply_turn' && (await casoCobreAMensagem(db, alvo.organizationId, alvo.conversationId)),
    rascunho: r.rascunho,
    assistido: r.assistido,
    foraPorConfiguracao: r.fora,
    podeCorrigir: r.correcoes < CORRECOES_POR_HORA && r.pessoa_devida !== 'infinity',
    recusaPorAvisar: r.recusada && !r.com_pessoa && !r.proibido,
  };
}

/** The AI cannot answer any more: does this conversation need a person now? */
export async function precisaDePessoa(db: Queryable, alvo: AlvoDoFecho): Promise<boolean> {
  const fatos = await lerFatos(db, alvo);
  return fatos === null || decidirFecho({ ...fatos, iaPodeResponder: false }) === 'pessoa';
}

/**
 * Whether the live turn that is ending without an answer may be asked, once, to give it. The request
 * is recorded before the model is called: a crash, a retry or a rescheduled job does not ask again.
 */
export async function reservarCorrecao(db: Queryable, alvo: AlvoDoFecho): Promise<boolean> {
  const fatos = await lerFatos(db, alvo);
  if (!fatos || decidirFecho({ ...fatos, iaPodeResponder: fatos.podeCorrigir }) !== 'responder') return false;
  await db.query(
    `update job_queue set payload = payload || jsonb_build_object('corrigiu_em', now())
      where organization_id = $1 and id = $2`,
    [alvo.organizationId, alvo.jobId],
  );
  return true;
}

/**
 * The audience or the keywords of the agents left this message out. That closes the turn only if
 * they were already so when the customer wrote, hence since when: the last time an agent of the
 * organization was published. A change in between sends the customer to a person.
 */
export async function carimbarForaPorConfiguracao(
  db: Queryable,
  job: { id: string; organization_id: string },
): Promise<void> {
  await db.query(
    `update job_queue
        set payload = payload || jsonb_build_object('fora_por_configuracao', coalesce(
              (select max(v.published_at) from ai_agents a
                 join ai_agent_versions v on v.organization_id = a.organization_id and v.id = a.published_version_id
                where a.organization_id = $1 and a.archived_at is null), '-infinity'::timestamptz))
      where organization_id = $1 and id = $2`,
    [job.organization_id, job.id],
  );
}

/**
 * The turn does not run: the conversation is paused, or the contact is always served by people. The
 * team knows, so nobody is called. Only on the first attempt: a later one may be looking at the pause
 * its own crash left in the middle of a handover, and that one still needs a person.
 */
export async function carimbarSaltadoPelaPausa(
  db: Queryable,
  job: { id: string; organization_id: string; kind: string; attempts: number },
): Promise<void> {
  if (job.kind !== 'inbound_turn' || job.attempts > 1) return;
  await db.query(
    `update job_queue set payload = payload || jsonb_build_object('${SALTADO_PELA_PAUSA}', attempts)
      where organization_id = $1 and id = $2`,
    [job.organization_id, job.id],
  );
}
