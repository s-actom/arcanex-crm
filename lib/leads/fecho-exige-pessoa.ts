/**
 * Only a person closes a deal. The AI moves cards between open stages; reaching a won or a lost
 * stage through any of its tools is refused here and becomes a request in the notice centre.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { preencher } from "@/lib/i18n/idioma-do-aviso";
import { normalizarIdioma, type Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";

export const CODIGO_FECHO_EXIGE_PESSOA = "fecho_exige_pessoa";

export type Desfecho = "won" | "lost";

export const fechaONegocio = (etapa: { is_won?: boolean | null; is_lost?: boolean | null }): Desfecho | null =>
  etapa.is_won ? "won" : etapa.is_lost ? "lost" : null;

/** Title and body of the notice, in the organization's language (the centre shows them as stored). */
export function textoDoPedidoDeFecho(
  desfecho: Desfecho,
  etapa: string,
  idioma: Idioma,
): { title: string; body: string } {
  return desfecho === "won"
    ? {
        title: traduzir("O assistente acha que um negócio foi ganho — confirme", idioma),
        body: preencher(
          traduzir("O assistente concluiu que este negócio deveria ir para {etapa}, que no seu funil é uma etapa de ganho. Só uma pessoa fecha um negócio. Ninguém mexeu no card: ele continua onde estava. Se a venda se confirmou, abra o card no funil e marque como ganho; se não, não há nada a fazer.", idioma),
          { etapa },
        ),
      }
    : {
        title: traduzir("O assistente acha que um negócio se perdeu — confirme", idioma),
        body: preencher(
          traduzir("O assistente concluiu que este negócio deveria ir para {etapa}, que no seu funil é uma etapa de perda. Só uma pessoa fecha um negócio. Ninguém mexeu no card: ele continua onde estava. Se o negócio se perdeu mesmo, abra o card no funil, marque como perdido e informe o motivo; se não, não há nada a fazer.", idioma),
          { etapa },
        ),
      };
}

function textoDaCriacaoRecusada(desfecho: Desfecho, etapa: string, idioma: Idioma): { title: string; body: string } {
  return {
    title:
      desfecho === "won"
        ? traduzir("O assistente quis registrar um negócio já ganho — confirme", idioma)
        : traduzir("O assistente quis registrar um negócio já perdido — confirme", idioma),
    body: preencher(
      traduzir("O assistente tentou criar um negócio direto em {etapa}, que no seu funil encerra o negócio. Só uma pessoa fecha um negócio, então nada foi criado. Abra o cliente: se o desfecho se confirmou, crie o negócio e encerre; se não, não há nada a fazer.", idioma),
      { etapa },
    ),
  };
}

/**
 * Records the request once per deal and outcome, then refuses. Always throws.
 * The notice is best effort: failing to write it never turns the refusal into a closing.
 */
export async function recusaFechoSemPessoa(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    leadId: string | null;
    /** A refused creation has no card: the notice points at the customer instead. */
    contactId?: string | null;
    desfecho: Desfecho;
    etapa: string;
    requestId: string;
    movidoParaAUltimaAberta?: boolean;
  },
): Promise<never> {
  try {
    const { data: org } = await supabase
      .from("organizations")
      .select("locale")
      .eq("id", input.organizationId)
      .maybeSingle();
    const idioma = normalizarIdioma((org as { locale?: string | null } | null)?.locale);
    const texto = input.leadId === null ? textoDaCriacaoRecusada : textoDoPedidoDeFecho;
    const pedido = texto(input.desfecho, `"${input.etapa}"`, idioma);
    const title = pedido.title;
    const body = input.movidoParaAUltimaAberta
      ? preencher(
          traduzir("Um fluxo de acompanhamento, num caminho escolhido pela classificação da IA, ia levar este negócio para {etapa}, que encerra o negócio. Só uma pessoa decide isso: o card foi para a última etapa aberta. Abra o card e encerre se o desfecho se confirmou.", idioma),
          { etapa: `"${input.etapa}"` },
        )
      : pedido.body;
    const ref = input.leadId
      ? { ref_kind: "lead", ref_id: input.leadId }
      : input.contactId
        ? { ref_kind: "contact", ref_id: input.contactId }
        : null;
    let jaAberto = supabase
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", input.organizationId)
      .eq("title", title)
      .eq("status", "open");
    if (ref) jaAberto = jaAberto.eq("ref_id", ref.ref_id);
    const aberto = await jaAberto.limit(1).maybeSingle();
    if (!aberto.data) {
      const { error } = await supabase.from("agent_inbox_items").insert({
        organization_id: input.organizationId,
        kind: "other",
        title,
        body,
        ...ref,
      });
      if (error) throw new Error(error.message);
    }
  } catch (error) {
    logger.error("[fecho-exige-pessoa] notice not recorded", {
      organization_id: input.organizationId,
      lead_id: input.leadId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  throw new ApiError(
    409,
    CODIGO_FECHO_EXIGE_PESSOA,
    undefined,
    input.requestId,
    input.leadId === null
      ? "Só uma pessoa fecha um negócio: não se cria um negócio já numa etapa de ganho ou de perda. Nada foi criado. Crie o negócio numa etapa aberta do funil ou passe a conversa a uma pessoa. Não diga ao cliente que o negócio foi fechado."
      : "Só uma pessoa fecha um negócio como ganho ou perdido. Nada foi alterado; o pedido ficou na Central para a equipe confirmar. Não diga ao cliente que o negócio foi fechado.",
  );
}

/**
 * The house agent, the only actor that may not close. A token marked `actor:ai_agent` that arrives
 * from outside carries its token id and no `agent_id`: an administrator issued it, so it is an
 * integration like any other.
 */
export const ehAgenteInterno = (actor: Actor): boolean =>
  actor.type === "ai_agent" && (actor.agent_id !== undefined || actor.api_token_id === undefined);
