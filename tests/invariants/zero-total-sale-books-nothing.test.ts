/** A sale discounted 100% records no revenue, and the 1-cent entries already booked are countered. */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_MANAGER, GOV_ORG, lastLine, seedGov, sql } from "./gov-helpers";

const MIGRATION = "supabase/migrations/20261223090000_9810_fully_discounted_sale_books_nothing.sql";
const ACCOUNT = "eeee9810-0000-4000-8000-00000000000a";
const METHOD = "eeee9810-0000-4000-8000-00000000000b";
const sale = (n: number) => `eeee9810-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;

const as = (user: string, call: string) =>
  sql(`set role authenticated;
       select set_config('request.jwt.claims','{"sub":"${user}"}',false);
       select ${call};`);

function openSale(n: number, discount: number): void {
  sql(`insert into public.sales (id, organization_id, number, discount_cents) values ('${sale(n)}','${GOV_ORG}',${981000 + n},${discount});
       insert into public.sale_items (organization_id, sale_id, description, unit_price_cents, total_cents)
       values ('${GOV_ORG}','${sale(n)}','Service',10000,10000);`);
}
const entries = (n: number) =>
  lastLine(
    sql(`select count(*)||'/'||coalesce(sum(case direction when 'in' then amount_cents else -amount_cents end),0)
           from public.financial_entries where sale_id='${sale(n)}';`),
  );

beforeAll(() => {
  seedGov();
  sql(`select public.fn_financeiro_provisionar();
       insert into public.financial_accounts (id, organization_id, name) values ('${ACCOUNT}','${GOV_ORG}','Till 9810') on conflict do nothing;
       insert into public.payment_methods (id, organization_id, name, account_id) values ('${METHOD}','${GOV_ORG}','Cash 9810','${ACCOUNT}') on conflict do nothing;`);
});

describe("fully discounted sale", () => {
  it("finalizes with a zero total and no cash entry; a partial discount still books the rest", () => {
    openSale(1, 10000);
    openSale(2, 9999);
    as(GOV_AGENT_A, `public.fn_finalizar_comanda('${GOV_ORG}','${sale(1)}','${METHOD}',0)`);
    as(GOV_AGENT_A, `public.fn_finalizar_comanda('${GOV_ORG}','${sale(2)}','${METHOD}',0)`);
    expect(lastLine(sql(`select status||'/'||total_cents from public.sales where id='${sale(1)}';`))).toBe("finalized/0");
    expect(entries(1)).toBe("0/0");
    expect(entries(2)).toBe("1/1");
    // Reversing a sale that never booked money is still allowed.
    as(GOV_MANAGER, `public.fn_estornar_comanda('${GOV_ORG}','${sale(1)}','test')`);
    expect(entries(1)).toBe("0/0");
  });

  it("counters an already booked cent once, and a later reversal does not counter it again", () => {
    sql(`insert into public.sales (id, organization_id, number, status, total_cents, finalized_at, payment_method_id)
           values ('${sale(3)}','${GOV_ORG}',981003,'finalized',0,now(),'${METHOD}');
         insert into public.financial_entries (organization_id, account_id, sale_id, direction, amount_cents, status, paid_at, origin)
           values ('${GOV_ORG}','${ACCOUNT}','${sale(3)}','in',1,'paid',now(),'sale');`);
    sql(readFileSync(MIGRATION, "utf8"));
    sql(readFileSync(MIGRATION, "utf8"));
    expect(entries(3)).toBe("2/0");
    expect(entries(2)).toBe("1/1");
    as(GOV_MANAGER, `public.fn_estornar_comanda('${GOV_ORG}','${sale(3)}','test')`);
    expect(entries(3)).toBe("2/0");
  });
});
