/**
 * A possible opt-out waiting for a person. It is an open notice in the AI inbox that points
 * to the conversation: while it is open, nothing automated is sent to the contact; a person
 * decides (block, or resolve the notice). No block and no closed deals on doubt.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoTexto } from "@/lib/i18n/idiomas";

export const REF_DA_DUVIDA_DE_SAIDA = "opt_out_review";

/** Which of these contacts have an open doubt. Unreadable state throws. */
export async function contatosEmDuvida(
  admin: SupabaseClient,
  organizationId: string,
  contactIds: readonly string[],
): Promise<Set<string>> {
  const { data: abertos, error } = await admin
    .from("agent_inbox_items")
    .select("ref_id")
    .eq("organization_id", organizationId)
    .eq("ref_kind", REF_DA_DUVIDA_DE_SAIDA)
    .neq("status", "resolved");
  if (error) throw new Error(`opt_out_review_unreadable: ${error.message}`);
  const conversas = ((abertos ?? []) as Array<{ ref_id: string | null }>)
    .map((a) => a.ref_id)
    .filter((id): id is string => Boolean(id));
  if (conversas.length === 0 || contactIds.length === 0) return new Set();
  const { data, error: erroDaConversa } = await admin
    .from("conversations")
    .select("contact_id")
    .eq("organization_id", organizationId)
    .in("id", conversas);
  if (erroDaConversa) throw new Error(`opt_out_review_unreadable: ${erroDaConversa.message}`);
  const pedidos = new Set(contactIds);
  return new Set(
    ((data ?? []) as Array<{ contact_id: string }>).map((c) => c.contact_id).filter((id) => pedidos.has(id)),
  );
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
