/**
 * The team must see that the daily cap is holding messages back: a reminder that leaves
 * tomorrow may be worthless. One open notice per number.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";

export async function avisarTetoDiario(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
): Promise<void> {
  try {
    const { data: aberto, error } = await admin
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("ref_kind", "channel_session")
      .eq("ref_id", channelSessionId)
      .eq("kind", "other")
      .neq("status", "resolved")
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (aberto) return;
    const idioma = await idiomaDoAviso(admin, organizationId);
    const { error: erroDoAviso } = await admin.from("agent_inbox_items").insert({
      organization_id: organizationId,
      kind: "other",
      severity: "warn",
      title: traduzir("O limite diário de envios do número foi atingido", idioma),
      body: traduzir(
        "Há lembretes, mensagens automáticas e mensagens agendadas que não saíram agora. Se o horário importa, avise o cliente por outro meio. Se o número já é usado há mais tempo do que o CRM sabe, indique a data em Conexões › Proteção de envio, no campo “Este número é usado desde”.",
        idioma,
      ),
      ref_kind: "channel_session",
      ref_id: channelSessionId,
    });
    if (erroDoAviso) throw new Error(erroDoAviso.message);
  } catch (err) {
    // The notice never changes the verdict: the message stays held either way.
    logger.warn("[pacing] daily cap notice not recorded", {
      organization_id: organizationId,
      channel_session_id: channelSessionId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "unknown",
    });
  }
}
