/** Migration 9814 repairs only rows nobody touched since the defect wrote them. */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const MIGRATION = "supabase/migrations/20261223090400_9814_repair_deal_money_rows.sql";
const ORG = "eeee9814-0000-4000-8000-000000000001";
const ACCOUNT = "eeee9814-0000-4000-8000-000000000002";
const id = (n: number) => `eeee9814-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
const one = (query: string) => lastLine(sql(query));

function deal(n: number, currency: string): void {
  sql(`insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, currency, value_cents)
       select '${id(n)}','${ORG}', pipeline_id, id, 'deal', '${currency}', 100000 from public.crm_stages
        where organization_id='${ORG}' and slug='carrinho_abandonado';`);
}
const sentProposal = (n: number, lead: number) =>
  sql(`insert into public.contacts (id, organization_id, display_name) values ('${id(n)}','${ORG}','c${n}');
       insert into public.crm_proposals (id, organization_id, lead_id, contact_id, status, titulo, total_cents, moeda, sent_at, prazo_dias_uteis, pagamento)
       values ('${id(n)}','${ORG}','${id(lead)}','${id(n)}','enviada','p',100000,'USD',now(),30,'50/50');
       insert into public.crm_lead_activities (organization_id, lead_id, source_module, source_id, type)
       values ('${ORG}','${id(lead)}','proposals','${id(n)}','proposal_value_changed');`);

beforeAll(() => {
  sql(`select public.fn_financeiro_provisionar();
       insert into public.organizations (id, slug, legal_name, display_name, locale, currency) values ('${ORG}','rep9814','r','r','en','EUR');
       insert into public.financial_accounts (id, organization_id, name) values ('${ACCOUNT}','${ORG}','Till');`);
});

describe("deal money repair", () => {
  it("moves an untouched recurring template to the deal currency, and nothing else", () => {
    for (const [n, currency] of [[1, "USD"], [2, "USD"], [3, "BRL"], [4, "USD"]] as const) {
      deal(n, currency);
      sql(`update public.crm_leads set recurring_value_cents=5000, recurring_period='monthly' where id='${id(n)}';
           insert into public.recurring_entries (id, organization_id, crm_lead_id, name, account_id, direction, amount_cents, currency, day_of_month)
           values ('${id(n)}','${ORG}','${id(n)}','Recorrência do negócio','${ACCOUNT}','in',5000,'EUR',extract(day from now())::int);`);
    }
    sql(`update public.recurring_entries set updated_at = now() + interval '1 minute' where id='${id(2)}';`);
    sql(`insert into public.crm_lead_activities (organization_id, lead_id, source_module, type, payload, created_at)
         values ('${ORG}','${id(4)}','crm','lead_edited','{"fields":["currency"]}', now() + interval '1 minute');`);
    sql(readFileSync(MIGRATION, "utf8"));
    const currencyOf = (n: number) => one(`select currency from public.recurring_entries where id='${id(n)}';`);
    expect([1, 2, 3, 4].map(currencyOf)).toEqual(["USD", "EUR", "EUR", "EUR"]);
  });

  it("matches the deal currency to the proposal that set its value, unless edited afterwards", () => {
    deal(11, "EUR");
    deal(12, "EUR");
    sentProposal(11, 11);
    sentProposal(12, 12);
    sql(`insert into public.crm_lead_activities (organization_id, lead_id, source_module, type, payload, created_at)
         values ('${ORG}','${id(12)}','crm','lead_edited','{"fields":["currency"]}', now() + interval '1 minute');`);
    sql(readFileSync(MIGRATION, "utf8"));
    const currencyOf = (n: number) => one(`select currency from public.crm_leads where id='${id(n)}';`);
    expect([currencyOf(11), currencyOf(12)]).toEqual(["USD", "EUR"]);
  });

  it("gives an untouched revision draft its delivery time and payment terms back", () => {
    deal(21, "EUR");
    sentProposal(21, 21);
    sql(`insert into public.crm_proposals (id, organization_id, lead_id, contact_id, titulo, substitui_id, versao)
         values ('${id(22)}','${ORG}','${id(21)}','${id(21)}','p','${id(21)}',2);`);
    sql(readFileSync(MIGRATION, "utf8"));
    expect(one(`select prazo_dias_uteis||'|'||pagamento from public.crm_proposals where id='${id(22)}';`)).toBe("30|50/50");
  });
});
