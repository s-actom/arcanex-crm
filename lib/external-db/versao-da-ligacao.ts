/**
 * The version of a connection row (`updated_at`). The writes that replace whole
 * lists are conditional on it, so a screen read before another change writes nothing.
 */
export const CODIGO_DE_VERSAO_ANTIGA = "external_db_versao_antiga";
export const AVISO_DE_VERSAO_ANTIGA =
  "A conexão mudou desde que esta tela foi aberta. Recarregamos os dados: confira e salve de novo.";

type Lista = "fontes" | "receitas";

/** The writes made from this tab: writing one list leaves a copy of the other one current. */
const seguintes = new Map<string, { lista: Lista; versao: string }>();

export function registarGravacao(connectionId: string, lista: Lista, antes: string, depois: string): void {
  if (antes !== depois) seguintes.set(`${connectionId} ${antes}`, { lista, versao: depois });
}

/** With `lista`, stops at a write of that same list: a copy from before it is an old one. */
export function versaoAtual(connectionId: string, versao: string, lista?: Lista): string {
  let atual = versao;
  for (;;) {
    const seguinte = seguintes.get(`${connectionId} ${atual}`);
    if (!seguinte || seguinte.lista === lista) return atual;
    atual = seguinte.versao;
  }
}
