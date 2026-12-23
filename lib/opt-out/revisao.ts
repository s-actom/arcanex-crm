/**
 * A possible opt-out waiting for a person. It is an open notice in the AI inbox that points
 * to the conversation: while it is open, nothing automated is sent to the contact; a person
 * decides (block, or resolve the notice). No block and no closed deals on doubt.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoTexto } from "@/lib/i18n/idiomas";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { lerPaginadoEmLotes } from "@/lib/supabase/pagina";

export const REF_DA_DUVIDA_DE_SAIDA = "opt_out_review";

/**
 * Which of these contacts have an open doubt. Unreadable state throws.
 *
 * The read starts from the contacts, never from the list of open notices: that list is cut
 * at 1000 rows and, sent back as ids, does not fit in a URL.
 */
export async function contatosEmDuvida(
  admin: SupabaseClient,
  organizationId: string,
  contactIds: readonly string[],
): Promise<Set<string>> {
  // Most organizations have no open doubt: any row (even a cut page) answers that first.
  const algum = await admin
    .from("agent_inbox_items")
    .select("ref_id")
    .eq("organization_id", organizationId)
    .eq("ref_kind", REF_DA_DUVIDA_DE_SAIDA)
    .neq("status", "resolved");
  if (algum.error) throw new Error(`opt_out_review_unreadable: ${algum.error.message}`);
  if (contactIds.length === 0 || (algum.data ?? []).length === 0) return new Set();
  const conversas = await lerPaginadoEmLotes<{ id: string; contact_id: string }>(
    contactIds,
    (lote, de, ate, contar) =>
      admin
        .from("conversations")
        .select("id, contact_id", contar ? { count: "exact" } : undefined)
        .eq("organization_id", organizationId)
        .in("contact_id", lote)
        .order("id")
        .range(de, ate),
  );
  if (conversas.erro || conversas.truncado) {
    throw new Error(`opt_out_review_unreadable: ${conversas.erro ?? "truncated"}`);
  }
  const donoDaConversa = new Map(conversas.linhas.map((c) => [c.id, c.contact_id]));
  const abertos = await buscaEmLotes<{ ref_id: string }>([...donoDaConversa.keys()], (lote) =>
    admin
      .from("agent_inbox_items")
      .select("ref_id")
      .eq("organization_id", organizationId)
      .eq("ref_kind", REF_DA_DUVIDA_DE_SAIDA)
      .neq("status", "resolved")
      .in("ref_id", lote),
  );
  if (abertos.error) throw new Error(`opt_out_review_unreadable: ${abertos.error.message}`);
  return new Set(abertos.data.map((a) => donoDaConversa.get(a.ref_id)!).filter(Boolean));
}

export async function temDuvidaDeSaidaAberta(
  admin: SupabaseClient,
  organizationId: string,
  contactId: string,
): Promise<boolean> {
  return (await contatosEmDuvida(admin, organizationId, [contactId])).has(contactId);
}

export async function abrirDuvidaDeSaida(
  admin: SupabaseClient,
  entrada: { organizationId: string; contactId: string; conversationId: string },
): Promise<void> {
  if (await temDuvidaDeSaidaAberta(admin, entrada.organizationId, entrada.contactId)) return;
  const { data } = await admin
    .from("organizations")
    .select("locale")
    .eq("id", entrada.organizationId)
    .maybeSingle();
  const idioma = idiomaDoTexto((data as { locale?: string | null } | null)?.locale ?? null);
  const { error } = await admin.from("agent_inbox_items").insert({
    organization_id: entrada.organizationId,
    kind: "other",
    severity: "warn",
    title: traduzir("Possível pedido para parar de receber mensagens", idioma),
    body: traduzir(
      "Os envios automáticos e de campanha para este contato estão suspensos. Leia a conversa: bloqueie o contato ou resolva este aviso para liberar os envios.",
      idioma,
    ),
    ref_kind: REF_DA_DUVIDA_DE_SAIDA,
    ref_id: entrada.conversationId,
  });
  if (error) throw new Error(error.message);
}
