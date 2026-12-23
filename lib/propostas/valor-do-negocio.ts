/**
 * O total de uma proposta enviada vira o valor do negócio, a menos que o negócio
 * já tenha venda registrada (#5254).
 *
 * Com venda (`crm_leads.valor_pelas_vendas = true`, migration 9450), `value_cents`
 * é a soma das vendas, gravada pelo gatilho em `vendas_registradas`, que não
 * dispara num UPDATE de `crm_leads`. Gravar o total da proposta por cima deixava
 * o card com um número e o painel de vendas com outro até a próxima mudança numa
 * venda. É a mesma regra que o PATCH do lead aplica (`app/api/v1/leads/_handler.ts`).
 *
 * Value and currency are written by the same UPDATE, so the card never shows the
 * proposal's number in the deal's old currency (V20). A deal holding a monthly value
 * in another currency keeps both: relabelling it would change what that value means.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Grava `totalCents` (em `currency`) como valor do negócio quando ele não é calculado pelas vendas.
 * Devolve se alguma linha mudou: quem chama só registra `proposal_value_changed`
 * quando o valor de fato mudou.
 */
export async function gravarValorDaPropostaNoNegocio(
  admin: SupabaseClient,
  alvo: { organizationId: string; leadId: string; totalCents: number; currency: string },
): Promise<boolean> {
  const { data } = await admin
    .from("crm_leads")
    .update({ value_cents: alvo.totalCents, currency: alvo.currency })
    .eq("organization_id", alvo.organizationId)
    .eq("id", alvo.leadId)
    .eq("valor_pelas_vendas", false)
    .or(`currency.eq.${alvo.currency},recurring_value_cents.is.null`)
    .select("id");
  return (data?.length ?? 0) > 0;
}
