/**
 * What the agent may read from an external database while talking to a customer.
 * One rule for every tool and for the item check.
 */
import type { McpContext } from "@/lib/mcp/types";

export type DecisaoDeLeitura = "livre" | "filtrar" | "recusar";

/** The single definition of "in a conversation": an agent turn, with or without a contact. */
export function estaEmConversa(ctx: Pick<McpContext, "turnoDoAgente">): boolean {
  return ctx.turnoDoAgente === true;
}

export function decidirLeituraNaConversa({
  emConversa,
  colunaDoCliente,
  colunas,
  colunasReais,
  publica,
}: {
  emConversa: boolean;
  colunaDoCliente: string | null | undefined;
  /** The released columns of the table. */
  colunas: ReadonlySet<string>;
  /** All column names of the real table, before the released list; `undefined` = unknown. */
  colunasReais: readonly string[] | undefined;
  publica: boolean;
}): DecisaoDeLeitura {
  if (!emConversa) return "livre";
  if (colunaDoCliente) {
    if (colunas.has(colunaDoCliente)) return "filtrar";
    // The table holds customer rows that cannot be filtered: the public mark does not open it.
    const alvo = colunaDoCliente.toLowerCase();
    if (!colunasReais || colunasReais.some((c) => c.toLowerCase() === alvo)) return "recusar";
  }
  return publica ? "livre" : "recusar";
}
