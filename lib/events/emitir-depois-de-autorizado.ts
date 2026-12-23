import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";

/**
 * `emit_event` for a change the caller has ALREADY made under its own permissions.
 *
 * The database refuses a direct session event about a row the session does not see (`entity_not_visible`), and the
 * change itself can put the row out of sight, or be about a row only partly visible (a colleague's contact on the
 * caller's appointment). Only that refusal is repeated by the server. Never call it before the write succeeded.
 */
export async function emitirDepoisDeAutorizado(
  supabase: SupabaseClient,
  aviso: {
    p_event_type: string;
    p_entity_kind: string;
    p_entity_id: string;
    p_payload: Record<string, unknown>;
    p_metadata: Record<string, unknown>;
    p_organization_id: string;
  },
): Promise<{ error: { message: string } | null }> {
  const { error } = await supabase.rpc("emit_event", aviso);
  if (error?.message !== "entity_not_visible") return { error };
  return { error: (await createAdminClient().rpc("emit_event", aviso)).error };
}
