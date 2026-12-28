import { sql } from "./gov-helpers";

/**
 * Drives the erasure queue the way the cron route does: each claim and each step
 * is its own transaction. The raw webhook log is emptied by its own cron (`webhook-log-retention`); a request waits
 * for both, so it runs here too unless the test is about that wait.
 */
export function tratarFila(maximo = 100, { semArquivo = false } = {}): void {
  for (let i = 0; i < maximo; i++) {
    const item = sql("select public.fn_lgpd_reclamar_apagamento();").trim();
    if (!item) break;
    while (sql(`select public.fn_lgpd_apagamento_passo('${item}');`).trim() === "mais");
  }
  while (!semArquivo && /"resta": true/.test(sql("select public.fn_lgpd_esvaziar_arquivo_passo();")));
  sql("select public.fn_lgpd_concluir_pedidos();");
}
