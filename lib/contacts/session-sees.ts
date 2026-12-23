/**
 * The question a route has to ask before it uses the service key on something that hangs from a contact.
 *
 * With "Hide other sellers' contacts" on, the database hides those rows from the seller's session
 * (9845). The service key skips that, so the row is read with the session first. Only a restricted
 * session is asked: with the option off, and for viewers, managers and admins, nothing changes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { AuthDual } from "@/lib/api/auth-dual";
import type { Role } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/server";

export interface Caller {
  organizationId: string;
  /** The caller's role; only an agent can be restricted. Unknown: ask the database. */
  role?: Role | null;
  /** The session client. Null: an API token or the server, which this option does not restrict. */
  session?: SupabaseClient | null;
}

const BATCH = 100;

/** A `resolveAuthDual` result: a token has no session to restrict. */
export function callerOf(authz: Extract<AuthDual, { ok: true }>): Caller {
  return authz.via === "token"
    ? { organizationId: authz.organizationId, session: null }
    : { organizationId: authz.organizationId, role: authz.papelDaSessao, session: authz.supabase };
}

async function restrictedSession(caller: Caller): Promise<SupabaseClient | null> {
  if (caller.session === null || (caller.role && caller.role !== "agent")) return null;
  const session = caller.session ?? (await createClient());
  const { data, error } = await session.rpc("fn_contact_scope");
  // When the scope cannot be read, treat the caller as restricted: the row read below still answers.
  if (error) return session;
  const scope = (data ?? []) as Array<{ organization_id: string; org_wide_read: boolean }>;
  return scope.some((s) => s.organization_id === caller.organizationId && !s.org_wide_read) ? session : null;
}

/** True only for a session the option restricts. For lists that would otherwise read ids for nothing. */
export async function isRestricted(caller: Caller): Promise<boolean> {
  return (await restrictedSession(caller)) !== null;
}

/** The ids of `table` this caller may not see. Empty for anyone the option does not restrict. */
export async function unseenBySession(
  caller: Caller,
  table: string,
  ids: ReadonlyArray<string | null | undefined>,
): Promise<ReadonlySet<string>> {
  const wanted = [...new Set(ids.filter((id): id is string => typeof id === "string" && id !== ""))];
  if (wanted.length === 0) return new Set();
  const session = await restrictedSession(caller);
  if (!session) return new Set();
  const unseen = new Set(wanted);
  for (let from = 0; from < wanted.length; from += BATCH) {
    const { data } = await session
      .from(table)
      .select("id")
      .eq("organization_id", caller.organizationId)
      .in("id", wanted.slice(from, from + BATCH));
    for (const row of (data ?? []) as Array<{ id: string }>) unseen.delete(row.id);
  }
  return unseen;
}

/** False only for a restricted session that cannot read this row: answer "not found". */
export async function sessionSees(caller: Caller, table: string, id: string | null | undefined): Promise<boolean> {
  return !(await unseenBySession(caller, table, [id])).has(id ?? "");
}
