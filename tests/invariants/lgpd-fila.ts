import { sql } from "./gov-helpers";

/**
 * Drives the erasure queue the way the cron route does: each claim and each step
 * is its own transaction.
 */
export function tratarFila(maximo = 100): void {
  for (let i = 0; i < maximo; i++) {
    const item = sql("select public.fn_lgpd_reclamar_apagamento();").trim();
    if (!item) break;
    while (sql(`select public.fn_lgpd_apagamento_passo('${item}');`).trim() === "mais");
  }
  sql("select public.fn_lgpd_concluir_pedidos();");
}
