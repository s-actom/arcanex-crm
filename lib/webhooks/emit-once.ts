/**
 * A stored webhook notice becomes one `event_log` row, even across resends.
 *
 * The state lives in the notice row of `webhook_events_log`:
 *  - `received`, `attempts >= 1`, `processed_at` set: a delivery is emitting it now;
 *  - `received`, `attempts >= 1`, `processed_at` null: the emission failed, any
 *    resend may take it over;
 *  - `processed`: the event exists.
 * Rows with `attempts = 0` predate this state and count as handled.
 *
 * Taking over is a compare-and-swap on `attempts`, so only one of two
 * simultaneous resends emits. A claim older than the lease belonged to a
 * process that died; `event_log` is checked before emitting again.
 *
 * A platform that sends only identifiers (`refetches`) repeats the same notice
 * for every new change, and its consumer reads the current state from the
 * store. There a repeat is joined only while an earlier event is still
 * untouched; after that it emits again.
 */
import { logger } from "@/lib/logger";
import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;
type Emit = (noticeId: string) => PromiseLike<{ error: { message: string } | null }>;

/** Far above the few seconds the platforms wait for an answer. */
const CLAIM_LEASE_MS = 60_000;

interface Notice {
  organizationId: string;
  noticeId: string;
}

/**
 * - `emitted`: this call created the event;
 * - `done`: it already existed;
 * - `busy`: another delivery holds the claim, the sender must try again;
 * - `failed`: nothing was emitted, the sender must try again.
 */
export type EmissionOutcome = "emitted" | "done" | "busy" | "failed";

/** Columns of a new notice row: it is born claimed by the delivery inserting it. */
export function claimedNotice() {
  return { attempts: 1, processed_at: new Date().toISOString() };
}

async function updateNotice(admin: Admin, notice: Notice, patch: Record<string, unknown>) {
  const { error } = await admin
    .from("webhook_events_log")
    .update(patch)
    .eq("id", notice.noticeId)
    .eq("organization_id", notice.organizationId);
  // Not fatal: an unreleased claim expires, an unmarked notice is found in `event_log`.
  if (error) {
    logger.error("[webhooks.emit-once] notice update failed", {
      organization_id: notice.organizationId,
      detail: error.message,
    });
  }
}

const markEmitted = (admin: Admin, notice: Notice) =>
  updateNotice(admin, notice, { status: "processed", processed_at: new Date().toISOString() });

const release = (admin: Admin, notice: Notice) =>
  updateNotice(admin, notice, { processed_at: null });

/** Emits for a notice this delivery has claimed. */
export async function emitClaimedNotice(
  admin: Admin,
  notice: Notice,
  emit: Emit,
): Promise<"emitted" | "failed"> {
  const { error } = await emit(notice.noticeId);
  if (error) {
    logger.error("[webhooks.emit-once] emit_event failed", {
      organization_id: notice.organizationId,
      detail: error.message,
    });
    await release(admin, notice);
    return "failed";
  }
  await markEmitted(admin, notice);
  return "emitted";
}

/** A resend of an already stored notice: emits only if its event is missing. */
export async function emitResentNotice(
  admin: Admin,
  key: {
    organizationId: string;
    provider: string;
    externalId: string;
    eventType: string;
    refetches?: boolean;
  },
  emit: Emit,
): Promise<EmissionOutcome> {
  const { data: row, error } = await admin
    .from("webhook_events_log")
    .select("id, status, attempts, processed_at")
    .eq("organization_id", key.organizationId)
    .eq("provider", key.provider)
    .eq("external_id", key.externalId)
    .maybeSingle();
  if (error || !row) return "failed";

  const attempts = Number(row.attempts ?? 0);
  if (!key.refetches && (row.status !== "received" || attempts < 1)) return "done";
  // `processed_at` is a claim only while the notice is `received`.
  const claimedAt = row.status === "received" ? row.processed_at : null;
  if (claimedAt && Date.now() - Date.parse(claimedAt) < CLAIM_LEASE_MS) return "busy";

  const notice = { organizationId: key.organizationId, noticeId: String(row.id) };
  const { data: claimed, error: claimError } = await admin
    .from("webhook_events_log")
    .update({ status: "received", attempts: attempts + 1, processed_at: new Date().toISOString() })
    .eq("id", notice.noticeId)
    .eq("organization_id", notice.organizationId)
    .eq("status", row.status)
    .eq("attempts", attempts)
    .select("id");
  if (claimError) return "failed";
  if (!claimed?.length) return "busy";

  let query = admin
    .from("event_log")
    .select("consumed_by")
    .eq("organization_id", key.organizationId)
    .eq("event_type", key.eventType)
    .eq("metadata->>external_id", key.externalId);
  // The drain moves a row to `processing` before any consumer runs.
  if (key.refetches) query = query.eq("status", "pending");
  const { data: events, error: eventError } = await query.limit(20);
  if (eventError) {
    await release(admin, notice);
    return "failed";
  }
  if (events?.some((e) => !key.refetches || !e.consumed_by?.length)) {
    await markEmitted(admin, notice);
    return "done";
  }
  return emitClaimedNotice(admin, notice, emit);
}
