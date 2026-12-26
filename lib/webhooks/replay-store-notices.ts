/**
 * Emits the store notices that were stored but never became an event: the
 * receiver answered 200 (or the platform gave up), so the order is ours to
 * bring in. Fifth queue of the `webhook-replay` cron.
 *
 * `emitResentNotice` claims each notice, so overlapping rounds and resends emit
 * once. After `MAX_ATTEMPTS` the notice is closed as `dead` and the company gets
 * a notice in the Central.
 */
import type { ResultadoDoReplay } from "@/lib/channels/reprocessar-arquivo-de-webhook";
import { avisoDeEventoMorto } from "@/lib/event-log/aviso-de-evento-morto";
import { logger } from "@/lib/logger";
import type { createAdminClient } from "@/lib/supabase/admin";
import { emitResentNotice } from "@/lib/webhooks/emit-once";
import { yampiEventToLogType } from "@/lib/yampi/config";

type Admin = ReturnType<typeof createAdminClient>;

/** Lets the delivery itself and the platform's first resend go first. */
const WAIT_MS = 2 * 60 * 1000;
/** Bodies older than this are emptied by the archive retention. */
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** One round a minute: about an hour of outage before giving up. */
export const MAX_ATTEMPTS = 60;
const BATCH = 50;
/** The scheduler gives the whole cron 45 s. */
const ROUND_BUDGET_MS = 10_000;

interface StoredNotice {
  id: string;
  organization_id: string;
  provider: string;
  event_type: string;
  external_id: string;
  attempts: number;
  payload_parsed: Record<string, unknown> | null;
}

/** The same event the receiver of each platform emits. */
function eventOf(row: StoredNotice) {
  const body = row.payload_parsed ?? {};
  if (row.provider === "yampi") {
    const merchant = body.merchant as { alias?: unknown } | undefined;
    return {
      // The receiver only stores supported events.
      eventType: yampiEventToLogType(row.event_type as Parameters<typeof yampiEventToLogType>[0]),
      entityKind: "yampi_webhook",
      entityId: row.id,
      payload: {
        webhook_event_id: row.id,
        external_id: row.external_id,
        yampi_event: row.event_type,
      },
      metadata: {
        external_id: row.external_id,
        yampi_event: row.event_type,
        merchant_alias: typeof merchant?.alias === "string" ? merchant.alias : null,
      },
    };
  }
  if (row.provider === "loja_integrada") {
    const [, store, ...resource] = row.external_id.split(":");
    return {
      eventType: row.event_type,
      entityKind: "loja_integrada_webhook",
      entityId: row.id,
      // The body hash that closes a Loja Integrada notice id is not part of the order id.
      payload: { webhook_event_log_id: row.id, pedido_id: resource.join(":").replace(/#[0-9a-f]{16}$/, "") },
      metadata: { external_id: row.external_id, store_id: store },
    };
  }
  const product = row.event_type.startsWith("product/");
  return {
    eventType: product ? "nuvemshop.product_synced" : `nuvemshop.${row.event_type.replace("/", "_")}`,
    entityKind: "nuvemshop_webhook",
    entityId: null,
    payload: product
      ? { ...body, product_id: String(body.id ?? ""), acao: row.event_type.slice("product/".length) }
      : body,
    metadata: { external_id: row.external_id, store_id: String(body.store_id ?? "") },
  };
}

async function giveUp(admin: Admin, row: StoredNotice, attempts: number): Promise<boolean> {
  const { data, error } = await admin
    .from("webhook_events_log")
    .update({ status: "dead", error_message: "store_replay_exhausted" })
    .eq("id", row.id)
    .eq("organization_id", row.organization_id)
    .eq("status", "received")
    .eq("attempts", attempts)
    .select("id");
  if (error || !data?.length) return false;

  const { title, body } = avisoDeEventoMorto({
    eventType: eventOf(row).eventType,
    tentativas: attempts,
    motivo: "store_replay_exhausted",
  });
  const { error: noticeError } = await admin.from("agent_inbox_items").insert({
    organization_id: row.organization_id,
    kind: "event_dead",
    severity: "critical",
    title,
    body,
  });
  // 23505: the Central already holds this notice open.
  if (noticeError && noticeError.code !== "23505") {
    logger.error("[webhook-replay] aviso na Central falhou", {
      organization_id: row.organization_id,
      detail: noticeError.message,
    });
  }
  return true;
}

/** The oldest waiting notices, leaving out the companies already served in this sweep. */
async function waiting(admin: Admin, now: Date, served: Set<string>): Promise<StoredNotice[]> {
  let query = admin
    .from("webhook_events_log")
    .select("id, organization_id, provider, event_type, external_id, attempts, payload_parsed")
    .in("provider", ["yampi", "loja_integrada", "nuvemshop"])
    .eq("status", "received")
    .eq("valid_signature", true)
    .gte("attempts", 1)
    .is("error_message", null)
    .gte("received_at", new Date(now.getTime() - WINDOW_MS).toISOString())
    .lt("received_at", new Date(now.getTime() - WAIT_MS).toISOString());
  if (served.size) query = query.not("organization_id", "in", `(${[...served].join(",")})`);
  const { data, error } = await query.order("received_at", { ascending: true }).limit(BATCH);
  if (error) throw new Error(`query_failed: ${error.message}`);
  return (data ?? []) as unknown as StoredNotice[];
}

/** One attempt on one notice. */
async function replayOne(admin: Admin, row: StoredNotice, result: ResultadoDoReplay): Promise<void> {
  if (row.attempts >= MAX_ATTEMPTS) {
    if (await giveUp(admin, row, row.attempts)) result.desistidas += 1;
    return;
  }
  const event = eventOf(row);
  const outcome = await emitResentNotice(
    admin,
    {
      organizationId: row.organization_id,
      noticeId: row.id,
      provider: row.provider,
      externalId: row.external_id,
      eventType: event.eventType,
      refetches: row.provider === "nuvemshop",
      closedByEvent: row.provider !== "nuvemshop",
    },
    () =>
      admin.rpc("emit_event", {
        p_event_type: event.eventType,
        p_entity_kind: event.entityKind,
        p_entity_id: event.entityId as string,
        p_payload: event.payload as never,
        p_metadata: event.metadata,
        p_organization_id: row.organization_id,
      }),
  );
  if (outcome === "emitted" || outcome === "done") result.processadas += 1;
  else result.ainda_falhando += 1;
}

/**
 * Sweeps while the round has time. Each sweep gives every waiting company one
 * batch, so one busy store does not hold back the others. A notice is tried once
 * per round.
 */
export async function replayStoreNotices(admin: Admin, now: Date): Promise<ResultadoDoReplay> {
  const started = Date.now();
  const timeLeft = () => Date.now() - started < ROUND_BUDGET_MS;
  const result: ResultadoDoReplay = { lidas: 0, processadas: 0, ainda_falhando: 0, desistidas: 0 };
  const tried = new Set<string>();

  let progressed = true;
  while (progressed && timeLeft()) {
    progressed = false;
    const served = new Set<string>();
    while (timeLeft()) {
      const rows = await waiting(admin, now, served);
      if (!rows.length) break;
      for (const row of rows) {
        served.add(row.organization_id);
        if (tried.has(row.id) || !timeLeft()) continue;
        tried.add(row.id);
        progressed = true;
        result.lidas += 1;
        await replayOne(admin, row, result);
      }
    }
  }
  return result;
}
