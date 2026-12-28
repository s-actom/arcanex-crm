/**
 * What happens once a proposal is known to have left: the send route and the
 * `proposta-travada` recovery call this same closing.
 */
import { audit } from "@/lib/audit";
import type { Actor } from "@/lib/api/handlers/types";
import { agendaRetornoNoCrm } from "@/lib/followup/retorno-crm";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { logger } from "@/lib/logger";
import { resolverAvisoDeRevisaoSeProntaOuEncerrada } from "@/lib/propostas/aviso-de-revisao";
import { buscarPadroesDaOrganizacao } from "@/lib/propostas/padroes-da-organizacao";
import { gravarValorDaPropostaNoNegocio } from "@/lib/propostas/valor-do-negocio";
import type { createAdminClient } from "@/lib/supabase/admin";

/**
 * N2 — traduz o código de recusa do agendamento em frase legível para a
 * timeline (`proposal_followup_skipped`). Códigos desconhecidos (futuros)
 * viajam crus em vez de virarem frase inventada.
 */
function motivoDaRecusa(codigo: string): string {
  if (codigo === "instante_fora_da_janela") return "a data calculada cai fora da janela de agendamento permitida";
  if (codigo === "instante_no_passado") return "a data calculada já passou";
  if (codigo === "instante_invalido") return "a data calculada é inválida";
  if (codigo === "negocio_nao_encontrado") return "o negócio não foi encontrado";
  if (codigo === "negocio_sem_contato") return "o negócio está sem contato vinculado";
  if (codigo === "cliente_nao_encontrado") return "o contato não foi encontrado";
  if (codigo === "contato_bloqueado") return "o contato bloqueou o atendimento";
  return codigo;
}

export interface PropostaParaFechar {
  id: string;
  lead_id: string | null;
  contact_id: string;
  numero: number | null;
  ano: number | null;
  substitui_id?: string | null;
  total_cents: number;
  moeda: string;
  valid_until: string | null;
}

/**
 * Marks the proposal sent and runs everything that follows. Returns the updated row, or
 * null when another run had already closed it: then nothing is repeated.
 */
export async function fecharEnvioDaProposta(
  admin: ReturnType<typeof createAdminClient>,
  entrada: {
    orgId: string;
    proposta: PropostaParaFechar;
    messageId: string;
    sentAt: string;
    actorUserId: string | null;
    temItens: boolean;
    requestId: string;
    /** File, recipient and model copy, when the caller has them at hand. */
    registro?: Record<string, unknown>;
  },
) {
  const { orgId, proposta, actorUserId, temItens, requestId } = entrada;
  const actor: Actor = actorUserId
    ? { type: "user", id: actorUserId }
    : { type: "webhook_source", id: "proposta-travada" };

  // The status filter is the claim: of the route and the cron, one closes.
  const { data: enviada } = await admin
    .from("crm_proposals")
    .update({
      ...entrada.registro,
      status: "enviada", sent_at: entrada.sentAt,
      sent_by_user_id: actorUserId, message_id: entrada.messageId,
    })
    .eq("organization_id", orgId).eq("id", proposta.id)
    .in("status", ["enviando", "rascunho"])
    .select("*").maybeSingle();
  if (!enviada) return null;

  const { data: lead } = proposta.lead_id
    ? await admin
        .from("crm_leads")
        .select("id, contact_id, value_cents")
        .eq("organization_id", orgId)
        .eq("id", proposta.lead_id)
        .maybeSingle()
    : { data: null };

  // N2 (aviso de revisão): enviada não está mais em rascunho — não faz mais
  // sentido revisar. Fire-and-forget, nunca derruba o envio já confirmado.
  void resolverAvisoDeRevisaoSeProntaOuEncerrada(admin, orgId, proposta.id, { forcar: true });

  // D4 — a v2 foi EFETIVAMENTE enviada: a v1 sai de cena (vira
  // `substituida`). Só aqui: nem na criação da v2 (revise/route.ts, onde a v1
  // continua `enviada` de propósito), nem em falha/fila (a v2 volta a
  // rascunho e a v1 segue vigente).
  //
  // `.eq("status", "enviada")` (achado Crítico da revisão C4): a v1 pode ter
  // sido decidida (aceita/recusada) ENQUANTO a v2 ficava em rascunho — nada
  // impede `decide/route.ts` de agir sobre ela nesse meio-tempo, porque só
  // exige `status = 'enviada'`. Sem o filtro, este UPDATE sobrescrevia a
  // decisão já registrada (e `decided_at`/`decided_by_user_id` continuavam
  // gravados numa linha que juridicamente não conta mais como aceita/
  // recusada). Com o filtro, a v1 só vira `substituida` se AINDA estiver
  // `enviada` — decidida, o UPDATE não afeta linha nenhuma, sem erro.
  // Achado Importante da revisão final da C3b+E1: o retorno automático da v1
  // (`v1.retorno_id`) sobrevivia à troca em silêncio — `agendaRetornoNoCrm`
  // recusa por `ja_existe_retorno` (o negócio já tem retorno aberto, que É o
  // da v1) e a v2 seguia sem `retorno_id`; o decide só cancela o retorno da
  // proposta que ele está decidindo, então R1 nunca era cancelado e disparava
  // depois do cliente já ter aceitado/recusado a v2. Guardamos aqui o
  // `retorno_id` da v1 para herdá-lo na v2 quando o agendamento novo colidir
  // com ele (ver bloco N2 abaixo).
  let retornoHerdadoDaV1: string | null = null;
  if (proposta.substitui_id) {
    const { data: v1AntesDaTroca } = await admin
      .from("crm_proposals")
      .select("retorno_id")
      .eq("organization_id", orgId)
      .eq("id", proposta.substitui_id)
      .maybeSingle();
    retornoHerdadoDaV1 = (v1AntesDaTroca as { retorno_id: string | null } | null)?.retorno_id ?? null;

    await admin
      .from("crm_proposals")
      .update({ status: "substituida" })
      .eq("organization_id", orgId)
      .eq("id", proposta.substitui_id)
      .eq("status", "enviada");
  }

  const totalDoLead = proposta.total_cents;
  const valorAntes = lead?.value_cents ?? null;
  if (proposta.lead_id) {
    // Com venda registrada o valor é a soma das vendas, e o envio não o troca (#5254).
    const valorMudou = temItens && await gravarValorDaPropostaNoNegocio(admin, {
      organizationId: orgId, leadId: proposta.lead_id, totalCents: totalDoLead,
      currency: proposta.moeda,
    });
    await emitLeadActivity(admin, {
      organizationId: orgId, leadId: proposta.lead_id, contactId: proposta.contact_id,
      type: "proposal_sent", sourceModule: "proposals", sourceId: proposta.id,
      actor,
      reason: `Proposta ${proposta.numero}/${proposta.ano} enviada ao cliente`,
    });
    if (valorMudou) {
      await emitLeadActivity(admin, {
        organizationId: orgId, leadId: proposta.lead_id, contactId: proposta.contact_id,
        type: "proposal_value_changed", sourceModule: "proposals", sourceId: proposta.id,
        actor,
        reason: `Valor do negócio atualizado de ${valorAntes ?? "—"} para ${totalDoLead} centavos em ${proposta.moeda} (proposta enviada)`,
      });
    }

    // N2 — ao enviar, agenda o retorno automático (nunca bloqueia o envio:
    // qualquer recusa/erro do agendamento é fire-and-forget).
    try {
      const padroes = await buscarPadroesDaOrganizacao(admin, orgId);
      const promessa = `Retomar a proposta ${proposta.numero}/${proposta.ano}`;
      const prometidoPara = new Date(Date.now() + padroes.followupDias * 24 * 60 * 60 * 1000).toISOString();
      // nunca depois da validade da proposta.
      const dentroDaValidade = !proposta.valid_until || prometidoPara.slice(0, 10) <= proposta.valid_until;
      if (dentroDaValidade) {
        const resultado = await agendaRetornoNoCrm(
          { admin, orgId, actor: { type: "api_token", id: "proposal:send" } },
          { leadId: proposta.lead_id },
          { motivo: promessa, prometidoPara, promessa },
        );
        if (resultado.ok) {
          await admin.from("crm_proposals").update({ retorno_id: resultado.retorno.id }).eq("organization_id", orgId).eq("id", proposta.id);
        } else if (resultado.codigo === "ja_existe_retorno" && retornoHerdadoDaV1) {
          // O retorno que já existe é o da v1 que acabamos de substituir: a
          // v2 herda o ponteiro, para o decide poder cancelá-lo quando o
          // cliente decidir sobre ELA (sem herança, R1 dispararia depois).
          await admin.from("crm_proposals").update({ retorno_id: retornoHerdadoDaV1 }).eq("organization_id", orgId).eq("id", proposta.id);
        } else if (resultado.codigo !== "ja_existe_retorno") {
          // `ja_existe_retorno`: o negócio já tem retorno (serve, e ele tem
          // atividade própria) — nada a registrar. Qualquer OUTRA recusa é um
          // follow-up que não virá e ninguém saberá: a timeline registra que
          // não agendou e por quê (N2: nunca em silêncio).
          await emitLeadActivity(admin, {
            organizationId: orgId, leadId: proposta.lead_id, contactId: proposta.contact_id,
            type: "proposal_followup_skipped", sourceModule: "proposals", sourceId: proposta.id,
            actor,
            reason: `Follow-up automático não agendado: ${motivoDaRecusa(resultado.codigo)}.`,
          });
        }
      }
    } catch (erro) {
      // Best-effort de verdade: o WhatsApp já entregou, a proposta já é
      // `enviada` — um erro inesperado aqui (banco instável no meio do
      // request) não pode transformar o envio feito num 500.
      logger.warn("proposal.send: follow-up automático falhou sem bloquear o envio", {
        organizationId: orgId, propostaId: proposta.id,
        erro: erro instanceof Error ? erro.message : String(erro),
      });
    }
  }
  // Proposta órfã (lead_id nulo — D10): não há negócio para atualizar nem
  // atividade para gravar; a proposta ainda vira `enviada` normalmente.

  void audit({
    action: "proposal.sent", actorUserId, organizationId: orgId,
    resourceType: "crm_proposals", resourceId: proposta.id, requestId,
    metadata: { numero: proposta.numero, ano: proposta.ano },
  });

  return enviada;
}
