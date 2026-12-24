/**
 * GET /api/v1/cron/storage-redaction
 *
 * Drains the LGPD `storage_redaction_queue` (one batch per call). Designed
 * to run from a scheduled cron (Vercel Cron / external cron) every few
 * minutes. Idempotent: rows transition pending → deleted | failed | skipped.
 *
 * Auth: `Authorization: Bearer <INTERNAL_CRON_SECRET>` (fail-closed when
 * secret missing). Mirrors `app/api/v1/cron/kb-conversations-batch/route.ts`.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { avisarPedidosFechados } from "@/lib/lgpd/avisos-de-pedidos-fechados";
import { drainStorageRedactionQueue } from "@/lib/lgpd/storage-redaction-queue";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
/** Passes per tick, and the time they may take (the scheduler cuts at 25 s). */
const PASSOS_POR_RODADA = 200;
const ORCAMENTO_DOS_APAGAMENTOS_MS = 15_000;
/** No new notice is started after this, counted from the start of the tick. */
const ORCAMENTO_DOS_AVISOS_MS = 20_000;

/**
 * What an erasure left to do, one person and one pass per call: each claim and
 * each pass is its own transaction, well inside the statement limit of the API.
 * A pass that is cut anyway counts as an attempt and reaches the administrators.
 */
async function tratarApagamentos(requestId: string): Promise<string | null> {
  const admin = createAdminClient();
  const inicio = Date.now();
  let erro: string | null = (await admin.rpc("fn_lgpd_expirar_exportacoes")).error?.message ?? null;
  for (let i = 0; i < PASSOS_POR_RODADA && Date.now() - inicio < ORCAMENTO_DOS_APAGAMENTOS_MS; i++) {
    const reclamado = await admin.rpc("fn_lgpd_reclamar_apagamento");
    if (reclamado.error) return reclamado.error.message;
    const item = reclamado.data as string | null;
    if (!item) break;
    const passo = await admin.rpc("fn_lgpd_apagamento_passo", { p_item: item });
    if (passo.error) {
      erro = passo.error.message;
      await admin.rpc("fn_lgpd_apagamento_cortado", { p_item: item, p_erro: passo.error.message });
    } else if (passo.data === "falhou") {
      logger.error("[storage-redaction] erasure item failed", { requestId, item });
    }
  }
  return erro;
}

/** With the files gone, the requests that have nothing left close, and only then is the person told. */
async function fecharPedidos(ate: number): Promise<string | null> {
  const admin = createAdminClient();
  const { error } = await admin.rpc("fn_lgpd_concluir_pedidos");
  if (error) return error.message;
  try {
    await avisarPedidosFechados(admin, ate);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * O QUE RODA DEPOIS DO PORTÃO DO PISO OCIOSO (#3773), na ordem do arquivo.
 *
 * O portão abaixo é saída antecipada da ROTA INTEIRA: em instalação ociosa a
 * rota sai antes de tudo isto. `tests/unit/cron-passa-pelo-portao.test.ts` lê o
 * AST deste arquivo e reprova quando o que está de fato abaixo do portão diverge
 * desta lista — passo novo que não roda na instalação parada não pode nascer
 * sem alguém ver.
 */
const PASSOS_DEPOIS_DO_PORTAO = [
  "const url",
  "const limitParam",
  "const limit",
  "const inicio",
  "try",
] as const;
void PASSOS_DEPOIS_DO_PORTAO;

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  // O PISO OCIOSO (#3731): A fila de redação de objeto é a única entrada da rodada.
  // A saída vem antes de qualquer consulta da rodada, e o portão responde de um
  // retrato em memória (`lib/cron/piso-ocioso.ts`): esta rota ia ao PostgREST a
  // cada batida só para descobrir que a fila está vazia.
  if (await recursoOcioso("redacao_de_storage")) return ok({ pulado: "recurso_ocioso" }, { requestId });

  const url = new URL(req.url);
  const limitParam = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
  const limit =
    Number.isFinite(limitParam) && limitParam > 0
      ? Math.min(limitParam, MAX_LIMIT)
      : DEFAULT_LIMIT;

  const inicio = Date.now();
  try {
    // What an erasure left to do (rows that only cite the person) and expired
    // export files: both end up in the queue drained right after.
    const erroDosApagamentos = await tratarApagamentos(requestId);
    if (erroDosApagamentos) {
      logger.error("[storage-redaction] erasure batch failed", { requestId, error_message: erroDosApagamentos });
    }
    const stats = await drainStorageRedactionQueue({ limit });
    const erroAoFechar = await fecharPedidos(inicio + ORCAMENTO_DOS_AVISOS_MS);
    if (erroAoFechar) {
      logger.error("[storage-redaction] closing requests failed", { requestId, error_message: erroAoFechar });
    }
    if (erroDosApagamentos || erroAoFechar) return fail("internal_error", "lgpd_erasure_batch_failed", 500, { requestId });
    return ok(stats, { requestId });
  } catch (error) {
    logger.error("[storage-redaction] queue drain failed", {
      requestId,
      error_message: error instanceof Error ? error.message : String(error),
    });
    return fail("internal_error", "storage_redaction_failed", 500, { requestId });
  }
}
