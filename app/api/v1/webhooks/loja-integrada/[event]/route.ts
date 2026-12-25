/**
 * POST /api/v1/webhooks/loja-integrada/[event]
 *
 * Recebedor do webhook da Loja Integrada (issue #5315), no mesmo caminho da
 * Nuvemshop (`app/api/v1/webhooks/nuvemshop/[event]/route.ts`):
 *
 *  1. Lê o corpo CRU (o segredo é conferido sobre ele, não sobre o JSON
 *     re-serializado).
 *  2. Acha a integração do tenant pela chave da loja
 *     (`tenant_integrations.store_metadata->>store_id`).
 *  3. Confere o segredo do webhook em TEMPO CONSTANTE; assinatura errada é
 *     recusada com 401 e NADA é gravado.
 *  4. Registra o aviso em `webhook_events_log` e emite no `event_log` um
 *     evento que só aponta para essa linha — o worker lê o corpo de lá e o
 *     pedido vira linha em `orders`, fora do ciclo da requisição.
 *
 * A Loja Integrada NÃO assina o corpo (não há HMAC como o da Nuvemshop): o
 * segredo combinado no header `x-loja-integrada-token` é o que autentica o
 * aviso, e sem ele a rota recusa — falha fechada.
 *
 * Aviso gravado é 200, mesmo que o evento não saia na hora: a tarefa periódica
 * `webhook-replay` volta a emiti-lo, e esgotadas as tentativas abre aviso na
 * Central. Só o aviso que não chegou a ser gravado responde 500.
 */

import { recusaDeModulo } from "@/lib/instalacao/porta-de-modulo";
import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
<<<<<<< HEAD
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
=======
import { lerCorpoComTeto, TETO_DO_AVISO } from "@/lib/api/corpo-com-teto";
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  CABECALHO_DA_LOJA,
  CABECALHO_DO_SEGREDO,
  PROVEDOR,
  eventoDoSlug,
  idDoAviso,
  segredoConfere,
} from "@/lib/loja-integrada/config";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { claimedNotice, emitClaimedNotice } from "@/lib/webhooks/emit-once";
import {
  MAX_STORE_BODY_BYTES,
  mayAuditRefusal,
  storeLimit,
  strangerBlocked,
  tooManyRequests,
  strangerLimit,
} from "@/lib/webhooks/store-receiver";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Admin = ReturnType<typeof createAdminClient>;

interface RouteCtx {
  params: Promise<{ event: string }>;
}

type Corpo = Record<string, unknown>;

function texto(valor: unknown): string | null {
  if (typeof valor === "string") {
    const limpo = valor.trim();
    return limpo.length > 0 ? limpo : null;
  }
  if (typeof valor === "number" && Number.isFinite(valor)) return String(valor);
  return null;
}

function objeto(valor: unknown): Corpo | null {
  return valor !== null && typeof valor === "object" && !Array.isArray(valor)
    ? (valor as Corpo)
    : null;
}

/**
 * One answer for unknown store, missing secret, wrong secret and module off for
 * the company: telling them apart would reveal which stores are connected.
 * Nothing is accepted, so a real store keeps being refused until it is fixed.
 */
async function refused(req: NextRequest) {
  return (await strangerLimit(req.headers)) ?? fail("unauthenticated", "invalid_signature", 401);
}

/** O corpo é o pedido no topo; `{ data }` e `{ pedido }` também são aceitos. */
function corpoDoPedido(body: Corpo): Corpo {
  return objeto(body.data) ?? objeto(body.pedido) ?? body;
}

<<<<<<< HEAD
/** The store of this delivery, or the answer that refuses it. */
async function autenticar(req: NextRequest, admin: Admin, evento: string, loja: string) {
=======
export async function POST(req: NextRequest, ctx: RouteCtx): Promise<NextResponse> {
  // Módulo desligado (o padrão de fábrica) = a rota não existe. 404 igual ao de
  // evento desconhecido, e ANTES de ler corpo ou tocar `tenant_integrations`:
  // instalação que não usa a Loja Integrada não recebe corpo de terceiro.
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "loja_integrada"))) {
    return fail("not_found", "Not found", 404);
  }

  const { event: slug } = await ctx.params;
  const evento = eventoDoSlug(slug);
  if (!evento) {
    return fail("not_found", `evento desconhecido da Loja Integrada: ${slug}`, 404);
  }

  const lido = await lerCorpoComTeto(req, TETO_DO_AVISO, {});
  if (!lido.ok) return lido.response;
  const rawBody = await lido.corpo.text();
  let body: Corpo;
  try {
    const parseado = JSON.parse(rawBody) as unknown;
    const comoObjeto = objeto(parseado);
    if (!comoObjeto) return fail("invalid_request", "payload_nao_e_objeto", 400);
    body = comoObjeto;
  } catch {
    return fail("invalid_request", "invalid_json", 400);
  }

  const pedido = corpoDoPedido(body);
  const loja =
    req.headers.get(CABECALHO_DA_LOJA)?.trim() ||
    texto(pedido.loja_id) ||
    texto(pedido.store_id) ||
    texto(body.loja_id) ||
    "";
  if (!loja) {
    return fail("invalid_request", "missing_store", 400);
  }

>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
  const { data: integracao, error: erroBusca } = await admin
    .from("tenant_integrations")
    .select("id, organization_id, webhook_secret_encrypted")
    .eq("provider", PROVEDOR)
    .eq("store_metadata->>store_id", loja)
    .maybeSingle();

  if (erroBusca) {
    // Ainda ANTES da conferência do segredo: quem lê esta resposta pode ser
    // qualquer um. O texto do banco fica no log.
    logger.error("[loja_integrada.webhook] tenant_integrations lookup failed", {
      loja,
      detalhe: erroBusca.message,
    });
    return fail("internal_error", "Não foi possível registrar o aviso.", 500);
  }
  if (!integracao) return await refused(req);
  if (!(await moduloLigado(admin, "loja_integrada", integracao.organization_id))) {
    return await recusaDeModulo(undefined, await refused(req), integracao.organization_id);
  }

  const segredoGuardado = integracao.webhook_secret_encrypted;
  if (!segredoGuardado) {
    // Sem segredo configurado não há como autenticar: recusa (falha fechada),
    // nunca "aceita porque não tem o que conferir".
    if (await mayAuditRefusal(integracao.organization_id)) {
      await audit({
        action: "loja_integrada.webhook_sem_segredo",
        organizationId: integracao.organization_id,
        metadata: { evento, loja },
      });
    }
    return await refused(req);
  }

  const dec = await admin.rpc("fn_decrypt_oauth", { ciphertext: segredoGuardado });
  if (dec.error || !dec.data) {
    // Same answer as an unknown store: an unreadable secret must not reveal it either.
    if (await mayAuditRefusal(integracao.organization_id)) {
      await audit({
        action: "loja_integrada.webhook_segredo_ilegivel",
        organizationId: integracao.organization_id,
        metadata: { evento, loja },
      });
    }
    return await refused(req);
  }

  const tokenRecebido = req.headers.get(CABECALHO_DO_SEGREDO);
  if (!segredoConfere(tokenRecebido, dec.data as string)) {
    if (await mayAuditRefusal(integracao.organization_id)) {
      await audit({
        action: "loja_integrada.webhook_invalid_signature",
        organizationId: integracao.organization_id,
        metadata: { evento, loja, tinha_token: Boolean(tokenRecebido) },
      });
    }
    // Assinatura errada/ausente: NADA é gravado (nem log de webhook, nem evento).
    return await refused(req);
  }

  return { integracao };
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<NextResponse> {
  // Módulo desligado (o padrão de fábrica) = a rota não existe. 404 igual ao de
  // evento desconhecido, e ANTES de ler corpo ou tocar `tenant_integrations`:
  // instalação que não usa a Loja Integrada não recebe corpo de terceiro.
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "loja_integrada"))) {
    return await recusaDeModulo(undefined, fail("not_found", "Not found", 404));
  }

  const { event: slug } = await ctx.params;
  const evento = eventoDoSlug(slug);
  if (!evento) {
    return fail("not_found", `evento desconhecido da Loja Integrada: ${slug}`, 404);
  }

  // Without the secret header nothing can be authenticated: refused before any read.
  if (!req.headers.get(CABECALHO_DO_SEGREDO)) return await refused(req);

  // With the store header, the store is authenticated before the body is buffered.
  const lojaDoCabecalho = req.headers.get(CABECALHO_DA_LOJA)?.trim();
  let autenticado = lojaDoCabecalho
    ? await autenticar(req, admin, evento, lojaDoCabecalho)
    : null;
  if (autenticado instanceof Response) return autenticado;
  if (!lojaDoCabecalho && (await strangerBlocked(req.headers))) return tooManyRequests();

  const read = await lerCorpoComTeto(req, MAX_STORE_BODY_BYTES, { requestId: randomUUID() });
  if (!read.ok) return read.response as NextResponse;
  const rawBody = await read.corpo.text();
  let body: Corpo;
  try {
    const parseado = JSON.parse(rawBody) as unknown;
    const comoObjeto = objeto(parseado);
    if (!comoObjeto) return fail("invalid_request", "payload_nao_e_objeto", 400);
    body = comoObjeto;
  } catch {
    return fail("invalid_request", "invalid_json", 400);
  }

  const pedido = corpoDoPedido(body);
  const loja =
    lojaDoCabecalho ||
    texto(pedido.loja_id) ||
    texto(pedido.store_id) ||
    texto(body.loja_id) ||
    "";
  if (!loja) {
    return fail("invalid_request", "missing_store", 400);
  }

  autenticado ??= await autenticar(req, admin, evento, loja);
  if (autenticado instanceof Response) return autenticado;
  const { integracao } = autenticado;

  const idDoRecurso =
    texto(pedido.id) ?? texto(pedido.pedido_id) ?? texto(body.id) ?? "sem-id";
  const externalId = idDoAviso(evento, loja, idDoRecurso);

  const headersJson: Record<string, string> = {};
  req.headers.forEach((valor, chave) => {
    const baixa = chave.toLowerCase();
    if (baixa === "authorization" || baixa === "cookie") return;
    // O segredo do webhook não vai para a trilha.
    if (baixa === CABECALHO_DO_SEGREDO) return;
    headersJson[chave] = valor;
  });

  const limit = await storeLimit(integracao.id);
  if (limit === "refused") return tooManyRequests();
  const deferred = limit === "deferred";

  const { data: aviso, error: erroLog } = await admin.from("webhook_events_log").insert({
    organization_id: integracao.organization_id,
    provider: PROVEDOR,
    http_method: "POST",
    headers: headersJson,
    raw_body: rawBody,
    payload_parsed: body,
    // A trilha guarda que o segredo foi conferido — nunca o segredo.
    signature_header: null,
    valid_signature: true,
    event_type: evento,
    external_id: externalId,
    status: "received",
    ...claimedNotice(),
    // Over the store's limit: stored unclaimed, for the periodic replay.
    ...(deferred ? { processed_at: null } : {}),
  }).select("id").single();

  if (erroLog || !aviso) {
    // A linha do aviso é a FONTE do corpo que o worker lê: sem ela o evento
    // apontaria para o nada. 500 para a Loja Integrada reenviar; o texto do
    // banco fica no log, não na resposta a terceiro.
    logger.error("[loja_integrada.webhook] webhook_events_log insert failed", {
      organization_id: integracao.organization_id,
      detalhe: erroLog?.message ?? "insert sem id",
    });
    return fail("internal_error", "Não foi possível registrar o aviso.", 500);
  }

  if (deferred) return ok({ accepted: true });

  const emit = () =>
    admin.rpc("emit_event", {
    p_event_type: evento,
    p_entity_kind: "loja_integrada_webhook",
    p_entity_id: aviso.id,
    // Só identificadores: o corpo fica em `webhook_events_log`, que tem
    // retenção (lib/channels/retencao-do-arquivo.ts); o `event_log` não tem.
    p_payload: { webhook_event_log_id: aviso.id, pedido_id: idDoRecurso },
    p_metadata: { external_id: externalId, store_id: loja },
    p_organization_id: integracao.organization_id,
  });

  // The notice is stored: 200 even when the emission fails, and the periodic
  // replay (`lib/webhooks/replay-store-notices.ts`) emits it.
  const outcome = await emitClaimedNotice(
    admin,
    { organizationId: integracao.organization_id, noticeId: aviso.id, attempts: 1, closedByEvent: true },
    emit,
  );
  if (outcome !== "emitted") return ok({ accepted: true });

  await audit({
    action: "loja_integrada.webhook_received",
    organizationId: integracao.organization_id,
    resourceType: "loja_integrada_webhook",
    resourceId: null,
    metadata: { evento, loja, external_id: externalId },
  });

  return ok({ accepted: true });
}
