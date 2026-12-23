/**
 * Which notices of the Central this caller may not see, because they point at a hidden contact.
 *
 * The route reads with the service key, so it asks twice with the session: for the notice itself
 * (the table's own rule) and for the record the notice points at, which also covers the kinds the
 * table rule does not (proposal, case, task).
 */
import { REFERENCIAS_DE_AVISO } from "@/lib/ai/inbox-destino";
import { unseenBySession, type Caller } from "@/lib/contacts/session-sees";

export interface NoticeRef {
  id: string;
  ref_kind: string | null;
  ref_id: string | null;
}

/** Referenced tables that hang from a contact. Configuration (agents, channels, flows) does not. */
const HANGING = new Set([
  "contacts",
  "conversations",
  "crm_leads",
  "calendar_appointments",
  "followup_enrollments",
  "agent_cases",
  "crm_proposals",
  "crm_tasks",
  "automation_rule_runs",
]);
const EXTRA: Record<string, string> = { demanda: "demandas", voice_call: "voice_calls", message: "messages" };

function tableOf(refKind: string): string | null {
  const table = (REFERENCIAS_DE_AVISO as Record<string, { tabela: string }>)[refKind]?.tabela ?? EXTRA[refKind];
  return table && (HANGING.has(table) || refKind in EXTRA) ? table : null;
}

export async function hiddenNotices(caller: Caller, items: ReadonlyArray<NoticeRef>): Promise<ReadonlySet<string>> {
  const hidden = new Set(await unseenBySession(caller, "agent_inbox_items", items.map((i) => i.id)));
  const byTable = new Map<string, NoticeRef[]>();
  for (const item of items) {
    const table = item.ref_kind && item.ref_id ? tableOf(item.ref_kind) : null;
    if (table) byTable.set(table, [...(byTable.get(table) ?? []), item]);
  }
  for (const [table, refs] of byTable) {
    const unseen = await unseenBySession(caller, table, refs.map((r) => r.ref_id));
    for (const ref of refs) if (unseen.has(ref.ref_id as string)) hidden.add(ref.id);
  }
  return hidden;
}
