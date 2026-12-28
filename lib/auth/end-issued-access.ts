import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Ends the sessions of a user and the access tokens already issued to them (9801):
 * signing out in GoTrue leaves an issued token working until it expires.
 * `keepSessionId` is the session that goes on. A failure is recorded and never
 * undoes what the caller already did.
 */
export async function endIssuedAccess(userId: string, keepSessionId?: string): Promise<void> {
  try {
    const { error } = await createAdminClient().rpc("fn_end_user_sessions", {
      p_user: userId,
      ...(keepSessionId ? { p_keep: keepSessionId } : {}),
    });
    if (error) throw new Error(error.message);
  } catch (e) {
    logger.error("issued access was not ended", { user_id: userId, message: e instanceof Error ? e.message : String(e) });
  }
}
