/**
 * POST /api/v1/webhooks/yampi/[token]
 *
 * Receptor nativo dos webhooks da Yampi:
 *  1. Recusa com 404 quando o módulo opcional `yampi` está desligado.
 *  2. Lê o corpo bruto (necessário para validar `X-Yampi-Hmac-SHA256`).
 *  3. Localiza `tenant_integrations` pelo `webhook_path_token` (provider = 'yampi').
 *  4. Decifra `webhook_secret_encrypted` e valida o HMAC-SHA256 em Base64.
 *  5. Insere em `webhook_events_log` protegido pelo índice único parcial
 *     `uniq_webhook_events_log_yampi` `(organization_id, external_id)`
 *     (`WHERE provider = 'yampi' AND external_id IS NOT NULL`). Se bater `23505`,
 *     é um reenvio: só emite se o aviso guardado ainda
 *     não tiver evento (`lib/webhooks/emit-once.ts`).
 *  6. Emite em `event_log` via `emit_event` um
 *     evento com SÓ identificadores (a linha do arquivo, o id externo e o tipo).
 *     O corpo, com os dados do cliente, fica no arquivo do webhook, que a
 *     retenção esvazia; o `event_log` não tem poda nem anonimização. O worker
 *     lê o corpo de lá.
 *  7. Responde 200 rápido para a Yampi não desativar o webhook.
 */

import { recusaDeModulo } from "@/lib/instalacao/porta-de-modulo";
import { createHash, randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { claimedNotice, emitClaimedNotice, emitResentNotice } from "@/lib/webhooks/emit-once";
import {
  MAX_STORE_BODY_BYTES,
  mayAuditRefusal,
  storeLimit,
  tooManyRequests,
  strangerLimit,
} from "@/lib/webhooks/store-receiver";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { isSupportedYampiEvent, YAMPI_PROVIDER, yampiEventToLogType } from "@/lib/yampi/config";
import { verifyYampiHmac } from "@/lib/yampi/hmac";
import { asObject, asText, unwrapData } from "@/lib/yampi/payload";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TOKEN_SHAPE = /^[0-9a-f]{48}$/;

interface RouteCtx {
  params: Promise<{ token: string }>;
}

function externalIdFor(event: string, body: Record<string, unknown>, rawBody: string): string {
  const resource = unwrapData(body.resource) ?? unwrapData(body.data) ?? body;
  const resourceId = asText(resource?.id) ?? asText(resource?.token);
  if (resourceId) {
    const time = asText(body.time);
    if (event === "order.status.updated" && time) {
      return `${event}:${resourceId}:${time}`;
    }
    return `${event}:${resourceId}`;
  }
  const digest = createHash("sha256").update(rawBody, "utf8").digest("hex").slice(0, 16);
  return `${event}:hash:${digest}`;
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<NextResponse> {
  const { token } = await ctx.params;
  // The exact shape `saveYampiConnection` generates: anything else never reaches the database.
  if (!TOKEN_SHAPE.test(token ?? "")) {
    return fail("not_found", "invalid yampi webhook token", 404);
  }

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "yampi"))) {
    return await recusaDeModulo(undefined, fail("not_found", "yampi_module_disabled", 404));
  }

  // The token is looked up before the body is read: a stranger's bytes are never buffered.
  const { data: integration, error: lookupErr } = await admin
    .from("tenant_integrations")
    .select("id, organization_id, status, webhook_secret_encrypted")
    .eq("provider", YAMPI_PROVIDER)
    .eq("webhook_path_token", token)
    .maybeSingle();

  if (lookupErr) {
    console.error("[yampi.webhook] tenant_integrations lookup failed", lookupErr.message);
    return fail("internal_error", "webhook_lookup_failed", 500);
  }
  if (!integration || integration.status === "disconnected") {
    return (await strangerLimit(req.headers)) ?? ok({ accepted: false, reason: "tenant_not_found" });
  }

  if (!(await moduloLigado(admin, "yampi", integration.organization_id))) {
    return await recusaDeModulo(undefined, fail("not_found", "yampi_module_disabled", 404));
  }

  // No secret configured: nothing can be verified. Refused like a bad signature, not a server fault.
  const storedSecret = integration.webhook_secret_encrypted as string | null;
  if (!storedSecret || storedSecret === "\\x") {
    if (await mayAuditRefusal(integration.organization_id)) {
      await audit({
        action: "yampi.webhook_invalid_signature",
        organizationId: integration.organization_id,
        metadata: { reason: "missing_secret" },
      });
    }
    return (await strangerLimit(req.headers)) ?? fail("unauthenticated", "invalid_signature", 401);
  }

  const read = await lerCorpoComTeto(req, MAX_STORE_BODY_BYTES, { requestId: randomUUID() });
  if (!read.ok) return read.response as NextResponse;
  const rawBody = await read.corpo.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return fail("invalid_request", "invalid_json", 400);
  }

  const body = asObject(parsed);
  if (!body) {
    return fail("invalid_request", "invalid_payload", 400);
  }

  const event = asText(body.event);
  if (!event) {
    return fail("invalid_request", "missing_event", 400);
  }

  const secret = await decryptWebhookSecret(admin, storedSecret);
  if (!secret) {
    await audit({
      action: "yampi.webhook_invalid_signature",
      organizationId: integration.organization_id,
      metadata: { reason: "decrypt_failed", event },
    });
    return fail("internal_error", "decrypt_failed", 500);
  }

  const sigHeader =
    req.headers.get("x-yampi-hmac-sha256") ?? req.headers.get("X-Yampi-Hmac-SHA256");

  if (!verifyYampiHmac(rawBody, sigHeader, secret)) {
    if (await mayAuditRefusal(integration.organization_id)) {
      await audit({
        action: "yampi.webhook_invalid_signature",
        organizationId: integration.organization_id,
        metadata: { event },
      });
    }
    return (await strangerLimit(req.headers)) ?? fail("unauthenticated", "invalid_signature", 401);
  }

  if (!isSupportedYampiEvent(event)) {
    return ok({ accepted: true, ignored: true, event });
  }

  const externalId = externalIdFor(event, body, rawBody);

  const headersJson: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower.startsWith("authorization") || lower === "cookie") return;
    headersJson[key] = value;
  });

  const limit = await storeLimit(integration.id);
  if (limit === "refused") return tooManyRequests();
  const deferred = limit === "deferred";

  const { data: aviso, error: insertErr } = await admin
    .from("webhook_events_log")
    .insert({
      organization_id: integration.organization_id,
      provider: YAMPI_PROVIDER,
      http_method: "POST",
      headers: headersJson,
      raw_body: rawBody,
      payload_parsed: body,
      signature_header: sigHeader ?? null,
      valid_signature: true,
      event_type: event,
      external_id: externalId,
      status: "received",
      ...claimedNotice(),
      // Over the store's limit: stored unclaimed, for the periodic replay.
      ...(deferred ? { processed_at: null } : {}),
    })
    .select("id")
    .single();

  const duplicate = insertErr?.code === "23505";
  if (!duplicate && (insertErr || !aviso)) {
    console.error("[yampi.webhook] webhook_events_log insert failed", insertErr?.message);
    return fail("internal_error", "webhook_log_failed", 500);
  }

  if (deferred) return ok({ accepted: true });

  const organizationId = integration.organization_id;
  const eventLogType = yampiEventToLogType(event);
  const merchant = asObject(body.merchant);
  const emit = (noticeId: string) =>
    admin.rpc("emit_event", {
      p_event_type: eventLogType,
      p_entity_kind: "yampi_webhook",
      p_entity_id: noticeId,
      p_payload: { webhook_event_id: noticeId, external_id: externalId, yampi_event: event },
      p_metadata: {
        external_id: externalId,
        yampi_event: event,
        merchant_alias: asText(merchant?.alias),
      },
      p_organization_id: organizationId,
    });

  const outcome = aviso
    ? await emitClaimedNotice(
        admin,
        { organizationId, noticeId: aviso.id, attempts: 1, closedByEvent: true },
        emit,
      )
    : await emitResentNotice(
        admin,
        {
          organizationId,
          provider: YAMPI_PROVIDER,
          externalId,
          eventType: eventLogType,
          closedByEvent: true,
        },
        emit,
      );
  if (outcome === "done") return ok({ accepted: true, idempotent: true });
  // The notice is stored: 200 even when the event is still missing. Yampi does not
  // promise a resend and disables the webhook after 30 failures, so the periodic
  // replay (`lib/webhooks/replay-store-notices.ts`) emits it.
  if (outcome !== "emitted") return ok({ accepted: true });

  await audit({
    action: "yampi.webhook_received",
    organizationId: integration.organization_id,
    resourceType: "yampi_webhook",
    resourceId: null,
    metadata: { event, external_id: externalId },
  });

  return ok({ accepted: true });
}
