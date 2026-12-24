/**
 * A faixa e o padrão da comissão de indicação (#6442) — PURO, sem I/O.
 *
 * O formulário "use client" da aba Indicações importa daqui. A leitura e a
 * gravação no banco moram em `percentual-de-comissao.ts`, que alcança
 * `lib/instalacao/config.ts` e `lib/env.ts`: no bundle do navegador, a
 * validação de env lança e a aba inteira cai em "Algo deu errado". Quem vigia
 * é `tests/unit/alcance-da-autorizacao-sem-env.test.ts`. Não importe nada com
 * I/O aqui.
 */

/**
 * Factory commission: nothing, until someone types a percentage on the screen. In
 * basis points (100 = 1%). Shipping a rate would promise money nobody decided to pay.
 */
export const PERCENTUAL_PADRAO_BPS = 0;

/** The same default as `PERCENTUAL_PADRAO_BPS`, as a percentage. */
export const PERCENTUAL_DE_INDICACAO_PADRAO = PERCENTUAL_PADRAO_BPS / 100;
export const PERCENTUAL_DE_INDICACAO_MINIMO = 0;
export const PERCENTUAL_DE_INDICACAO_MAXIMO = 100;

/** O valor só vale se for inteiro de 0 a 100. `null` = inválido. */
export function percentualDeIndicacaoValido(bruto: unknown): number | null {
  if (typeof bruto !== "number" || !Number.isInteger(bruto)) return null;
  if (bruto < PERCENTUAL_DE_INDICACAO_MINIMO || bruto > PERCENTUAL_DE_INDICACAO_MAXIMO) return null;
  return bruto;
}

/** Percentual -> bps. Qualquer coisa fora da faixa cai no padrão de fábrica (0%). */
export function bpsDoPercentual(bruto: unknown): number {
  const percentual = percentualDeIndicacaoValido(bruto);
  return percentual === null ? PERCENTUAL_PADRAO_BPS : percentual * 100;
}
