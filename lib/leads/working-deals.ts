/**
 * The deals day-to-day work still follows: the open ones, plus the won ones standing in a
 * post-sale stage (`crm_stages.keeps_won`). For money, reports and rules those are sales;
 * for messages, deadlines and notices they keep moving.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export async function postSaleStageIds(db: SupabaseClient, organizationId: string): Promise<string[]> {
  try {
    const { data, error } = await db
      .from("crm_stages")
      .select("id, keeps_won")
      .eq("organization_id", organizationId)
      .eq("keeps_won", true);
    if (error) return [];
    return ((data ?? []) as Array<{ id: string; keeps_won: boolean | null }>)
      .filter((stage) => stage.keeps_won === true)
      .map((stage) => stage.id);
  } catch {
    return [];
  }
}

/** Narrows a `crm_leads` query to the working deals. */
export function onlyWorkingDeals<Q>(query: Q, stageIds: readonly string[]): Q {
  // Structural view: inferring over the PostgREST builder type is too deep for the compiler.
  const q = query as unknown as { eq(column: string, value: string): Q; or(filters: string): Q };
  return stageIds.length === 0
    ? q.eq("status", "open")
    : q.or(`status.eq.open,and(status.eq.won,stage_id.in.(${stageIds.join(",")}))`);
}

/** For routing by status: a post-sale order reads as the deal still in progress that it is. */
export function comoTrabalho<T extends { status: string; stage_id?: string | null }>(
  rows: readonly T[],
  stageIds: readonly string[],
): T[] {
  return rows.map((row) =>
    row.status === "won" && stageIds.includes(row.stage_id ?? "") ? { ...row, status: "open" } : row,
  );
}
