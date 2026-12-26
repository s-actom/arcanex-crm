import { logger } from "@/lib/logger";

/** A database answer that failed, logged with its cause under the request reference. */
export function registarFalhaDoBanco(
  onde: string,
  causa: { message?: string; code?: string } | null,
  contexto: { organizationId: string; requestId?: string | null },
): void {
  logger.error("[ai_agents] a operação no banco não concluiu", {
    onde,
    organization_id: contexto.organizationId,
    request_id: contexto.requestId ?? null,
    error: (causa?.message ?? "sem detalhe").slice(0, 500),
    ...(causa?.code ? { code: causa.code } : {}),
  });
}
