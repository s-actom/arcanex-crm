/**
 * A sale recorded on a deal stays on that deal when it is taken to another
 * pipeline, while the copy inherits `value_cents`. Counting the copy's win too
 * would count the same money twice, so the copy and its origins are one deal.
 *
 * Only a TRANSFER links them. A new attempt (`retomado_de_lead_id` = origin) is
 * another sale, and so is the after-sale card of an origin that stayed won.
 */
import { origemDoMesmoNegocio } from "@/lib/leads/origem-do-mesmo-negocio";

export interface NegocioDaCadeia {
  id: string;
  retomado_de_lead_id?: string | null;
  /** `source_metadata.clonado_de.lead_id`. */
  clonado_de?: string | null;
}

export interface OrigemDaCadeia extends NegocioDaCadeia {
  status: string;
  tem_venda_registrada: boolean;
}

/** The won deals whose money is already recorded on an origin of theirs, at any depth. */
export async function ganhosComVendaNaOrigem(
  ganhos: readonly NegocioDaCadeia[],
  lerOrigens: (ids: string[]) => Promise<OrigemDaCadeia[]>,
): Promise<Set<string>> {
  const cobertos = new Set<string>();
  const vistos = new Set<string>();
  // One level of the chain per turn; `ganho` is the deal the walk started from.
  let nivel: { ganho: string; negocio: NegocioDaCadeia }[] = ganhos.map((g) => ({ ganho: g.id, negocio: g }));
  while (nivel.length > 0) {
    const elos = nivel.flatMap(({ ganho, negocio }) => {
      const origem = origemDoMesmoNegocio(negocio);
      if (!origem) return [];
      const passo = `${ganho}:${origem}`;
      if (vistos.has(passo)) return [];
      vistos.add(passo);
      return [{ ganho, origem }];
    });
    if (elos.length === 0) break;
    const lidas = new Map((await lerOrigens([...new Set(elos.map((e) => e.origem))])).map((o) => [o.id, o]));
    nivel = elos.flatMap(({ ganho, origem }) => {
      const lida = lidas.get(origem);
      if (!lida || lida.status === "won") return [];
      if (lida.tem_venda_registrada) {
        cobertos.add(ganho);
        return [];
      }
      return [{ ganho, negocio: lida }];
    });
  }
  return cobertos;
}
