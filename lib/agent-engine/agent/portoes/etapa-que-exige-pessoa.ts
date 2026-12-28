/**
 * The stage marked "requires a person" (`crm_stages.requires_human`): whoever marked it counts on the
 * AI not answering there.
 *
 * It runs after the audience and the keywords: where the AI was told not to speak, it does not write
 * to say that somebody will. Only a message of the customer asks for a person: a follow-up and the
 * team's answer to a case go on as configured. In assisted mode a person approves every reply already.
 */
import { avisarLeadDaEscalacao } from '../aviso-de-escalacao';
import { passarConversaPorFalha } from '../passagem-por-falha';
import type { TurnoNoPortao } from './atendimento';
import type { PedidosDoCliente } from './pedidos-do-cliente';

/** `true`: the turn ends here. A thank-you, or a message another turn has, ends it and calls nobody. */
export async function passarEtapaQueExigePessoa(
  { pool, job, tenantId, leadId, conversationId, log }: TurnoNoPortao,
  { avisoDaEscalacao }: Pick<PedidosDoCliente, 'avisoDaEscalacao'>,
): Promise<boolean> {
  if (job.kind !== 'inbound_turn') return false;
  const { rowCount } = await pool.query(
    `select 1
       from crm_leads l
       join crm_stages s on s.organization_id = l.organization_id and s.id = l.stage_id
      where l.organization_id = $1 and l.contact_id = $2 and s.requires_human
        -- an open deal, or a won order still in a post-sale stage
        and (l.status = 'open' or (l.status = 'won' and s.keeps_won))
      limit 1`,
    [tenantId, leadId],
  );
  if (!rowCount) return false;
  const { ids, base } = avisoDaEscalacao();
  const desfecho = await passarConversaPorFalha(
    pool,
    { organizationId: tenantId, contactId: leadId, conversationId, jobId: job.id },
    log,
    {
      causa: 'etapa_exige_pessoa',
      avisarNoTurno: () => avisarLeadDaEscalacao(pool, ids, { ...base, motivo: 'outro', semTetoDeRespostas: true }),
    },
  );
  log.info('deal in a stage that requires a person: the AI does not answer', { kind: job.kind, desfecho });
  return true;
}
