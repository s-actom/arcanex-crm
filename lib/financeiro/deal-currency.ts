/**
 * The currency of a deal's money, for everything a win writes (order and recurring template).
 *
 * `crm_leads.currency` has `DEFAULT 'BRL'`, so 'BRL' there means "nobody chose" and the
 * company's currency applies. The known limit: a real BRL deal in a non-BRL company cannot
 * be told apart from the default in this column.
 */
export const MOEDA_PADRAO_DO_LEAD = "BRL";

export function dealCurrency(dealValue: string | null | undefined, organizationCurrency: string): string {
  return dealValue && dealValue !== MOEDA_PADRAO_DO_LEAD ? dealValue : organizationCurrency;
}
