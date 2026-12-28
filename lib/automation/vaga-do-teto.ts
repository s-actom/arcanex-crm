import type { SupabaseClient } from "@supabase/supabase-js";

import { registrarEnvioNoLedger } from "@/lib/agent-engine/pacing/ledger-supabase";
import { logger } from "@/lib/logger";

/**
 * Settles a send allowed by `checkDailyLimit`: a send that left is counted once (the taken
 * slot already is that count); one that did not leave gives its slot back. Never throws.
 */
export async function fecharVaga(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
  vaga: { reservaId?: string } | null | undefined,
  saiu: boolean,
): Promise<void> {
  if (!vaga?.reservaId) {
    if (saiu) await registrarEnvioNoLedger(admin, organizationId, channelSessionId);
    return;
  }
  if (saiu) return;
  const { error } = await admin
    .from("pacing_ledger")
    .delete()
    .eq("organization_id", organizationId)
    .eq("id", vaga.reservaId);
  if (error) logger.warn("[pacing] vaga não devolvida", { organizationId, channelSessionId, causa: error.message });
}
