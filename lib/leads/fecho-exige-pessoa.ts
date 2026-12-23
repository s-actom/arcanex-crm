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

/**
 * Records the request once per deal and outcome, then refuses. Always throws.
 * The notice is best effort: failing to write it never turns the refusal into a closing.
 */
export async function recusaFechoSemPessoa(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    leadId: string | null;
    desfecho: Desfecho;
    etapa: string;
    requestId: string;
  },
): Promise<never> {
  try {
    const { data: org } = await supabase
      .from("organizations")
      .select("locale")
      .eq("id", input.organizationId)
      .maybeSingle();
    const idioma = normalizarIdioma((org as { locale?: string | null } | null)?.locale);
    const { title, body } = textoDoPedidoDeFecho(input.desfecho, `"${input.etapa}"`, idioma);
    const aberto = input.leadId
      ? await supabase
          .from("agent_inbox_items")
          .select("id")
          .eq("organization_id", input.organizationId)
          .eq("ref_id", input.leadId)
          .eq("title", title)
          .eq("status", "open")
          .limit(1)
          .maybeSingle()
      : null;
    if (!aberto?.data) {
      const { error } = await supabase.from("agent_inbox_items").insert({
        organization_id: input.organizationId,
        kind: "other",
        title,
        body,
        ...(input.leadId ? { ref_kind: "lead", ref_id: input.leadId } : {}),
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
    "Só uma pessoa fecha um negócio como ganho ou perdido. Nada foi alterado; o pedido ficou na Central para a equipe confirmar. Não diga ao cliente que o negócio foi fechado.",
  );
}

/** The AI is the actor the handlers can recognise; MCP tools add their own rule (no person behind them). */
export const ehIA = (actor: Actor): boolean => actor.type === "ai_agent";
