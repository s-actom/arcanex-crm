/**
 * The card a copy continues: `source_metadata.clonado_de`, written by the
 * pipeline transfer and by the after-sale continuation. A new attempt
 * (`retomado_de_lead_id` = that card) is a different deal.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function origemDoMesmoNegocio(negocio: {
  retomado_de_lead_id?: string | null;
  /** `source_metadata.clonado_de.lead_id`. */
  clonado_de?: string | null;
}): string | null {
  const origem = negocio.clonado_de;
  return origem && UUID.test(origem) && negocio.retomado_de_lead_id !== origem ? origem : null;
}
