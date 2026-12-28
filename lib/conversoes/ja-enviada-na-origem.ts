/**
 * The ledger is keyed by lead, and a transfer or an after-sale continuation is a
 * new lead. Before sending, ask whether a card on the same line already sent the
 * same conversion: one this card continues, or one that continues it (the copy
 * can be processed first while the origin waits for a retry).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { origemDoMesmoNegocio } from "@/lib/leads/origem-do-mesmo-negocio";

export interface ConversaoPorEnviar {
  plataforma: string;
  evento: string;
  /** Stage events: what goes out on the wire, which differs from the ledger key per stage. */
  googleActionId?: string | null;
  eventoMeta?: string | null;
  /** Purchase only: another amount or currency is another sale. */
  compra?: Valor;
}

interface Valor {
  value_cents: number | null;
  currency: string | null;
}

interface Cartao extends Valor {
  id: string;
  contact_id: string | null;
  retomado_de_lead_id?: string | null;
  source_metadata?: unknown;
}

const origemDe = (cartao: Pick<Cartao, "retomado_de_lead_id" | "source_metadata">) =>
  origemDoMesmoNegocio({
    retomado_de_lead_id: cartao.retomado_de_lead_id,
    clonado_de: (cartao.source_metadata as { clonado_de?: { lead_id?: string } } | null | undefined)
      ?.clonado_de?.lead_id,
  });

const mesmoValor = (a: Valor, b: Valor) =>
  a.value_cents === null ||
  b.value_cents === null ||
  (a.value_cents === b.value_cents && a.currency === b.currency);

export interface NaMesmaLinha {
  enviada: boolean;
  /**
   * The card whose id identifies the purchase on the platform. Origin and copy
   * share it, so two sends that cross are one purchase there too.
   */
  cartaoDaCompra: string;
}

/** Read failures throw: they must never authorize a second send. */
export async function conversaoNaMesmaLinha(
  admin: SupabaseClient,
  organizationId: string,
  lead: Cartao,
  conversao: ConversaoPorEnviar,
): Promise<NaMesmaLinha> {
  const sozinho = { enviada: false, cartaoDaCompra: lead.id };
  if (!lead.contact_id) return sozinho;
  // A copy keeps the contact, so the whole line is among the contact's cards.
  const { data, error } = await admin
    .from("crm_leads")
    .select("id, contact_id, value_cents, currency, retomado_de_lead_id, source_metadata")
    .eq("organization_id", organizationId)
    .eq("contact_id", lead.contact_id);
  if (error) throw new Error("Não foi possível ler os negócios da mesma linha.");
  const cartoes = new Map(((data ?? []) as Cartao[]).map((c) => [c.id, c]));

  const linha = new Map<string, Cartao>();
  let cartaoDaCompra = lead.id;
  let origem = cartoes.get(origemDe(lead) ?? "");
  while (origem && origem.id !== lead.id && !linha.has(origem.id)) {
    linha.set(origem.id, origem);
    if (conversao.compra && mesmoValor(conversao.compra, origem)) cartaoDaCompra = origem.id;
    origem = cartoes.get(origemDe(origem) ?? "");
  }
  const descendentes = new Set([lead.id]);
  for (const id of descendentes) {
    for (const c of cartoes.values()) {
      if (origemDe(c) !== id || linha.has(c.id) || descendentes.has(c.id)) continue;
      descendentes.add(c.id);
      linha.set(c.id, c);
    }
  }
  if (linha.size === 0) return sozinho;

  const { data: envios, error: erroEnvios } = await admin
    .from("ad_conversion_dispatches")
    .select("lead_id, status, event_name, value_cents, currency, google_action_id, meta_event_name, remote_request_id")
    .eq("organization_id", organizationId)
    .eq("platform", conversao.plataforma)
    .in("lead_id", [...linha.keys()]);
  if (erroEnvios) throw new Error("Não foi possível consultar o registro de conversão.");
  const enviada = (envios ?? []).some((e) => {
    const cartao = linha.get(e.lead_id);
    if (!cartao || (e.status !== "sent" && !e.remote_request_id)) return false;
    // A purchase only repeats a purchase; a stage event, only a stage event.
    if ((e.event_name === "Purchase") !== Boolean(conversao.compra)) return false;
    // What was reported decides, not what the card says today.
    if (conversao.compra && !mesmoValor(conversao.compra, e.value_cents == null ? cartao : e)) return false;
    return (
      e.event_name === conversao.evento ||
      (Boolean(conversao.googleActionId) && e.google_action_id === conversao.googleActionId) ||
      (Boolean(conversao.eventoMeta) && e.meta_event_name === conversao.eventoMeta)
    );
  });
  return { enviada, cartaoDaCompra };
}
