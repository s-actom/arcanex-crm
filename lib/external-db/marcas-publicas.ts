/**
 * What changed in the public marks of a connection, as the audit records it:
 * tables as `schema.tabela`; recipes by id, recipe and label. Never parameters,
 * columns or filters.
 */
import type { Fonte } from "./fontes";
import type { InstanciaDeReceita } from "./receitas/tipos";

export const tabelasMarcadas = (fontes: readonly Fonte[]) =>
  fontes.filter((f) => f.publica === true).map((f) => `${f.schema}.${f.tabela}`);

export const receitasMarcadas = (instancias: readonly InstanciaDeReceita[]) =>
  instancias.filter((i) => i.publica === true).map(({ id, receita, rotulo }) => ({ id, receita, rotulo }));

export function mudancasDeMarca<T>(antes: T[], depois: T[], chave: (item: T) => string) {
  const fora = (de: T[], em: T[]) => {
    const vistas = new Set(em.map(chave));
    return de.filter((item) => !vistas.has(chave(item)));
  };
  return { marcadas: fora(depois, antes), desmarcadas: fora(antes, depois) };
}
