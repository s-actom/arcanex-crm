/** Stock order funnel: a paid sale stays won through fulfilment; changed funnels are left alone. */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const MIGRATION = "supabase/migrations/20261223090300_9813_post_sale_stages_keep_the_sale.sql";
const org = (n: number) => `eeee9813-0000-4000-8000-00000000000${n}`;

const createOrg = (n: number, locale: string) =>
  sql(`insert into public.organizations (id, slug, legal_name, display_name, locale)
       values ('${org(n)}','ps${n}','ps${n}','ps${n}','${locale}');`);
const stageId = (n: number, slug: string) =>
  `(select id from public.crm_stages where organization_id='${org(n)}' and slug='${slug}')`;
const newLead = (n: number, suffix: number) => {
  const id = `eeee9813-0000-4000-8000-000000000${n}${String(suffix).padStart(2, "0")}`;
  sql(`insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title)
       select '${id}','${org(n)}', pipeline_id, id, 'sale' from public.crm_stages
        where organization_id='${org(n)}' and slug='carrinho_abandonado';`);
  return id;
};
const move = (n: number, lead: string, slug: string) =>
  sql(`update public.crm_leads set stage_id=${stageId(n, slug)} where id='${lead}';`);
/** A move as the app makes it: the update, then its timeline line in a second transaction. */
const appMove = (n: number, lead: string, slug: string) => {
  const from = lastLine(sql(`select stage_id from public.crm_leads where id='${lead}';`));
  move(n, lead, slug);
  sql(`insert into public.crm_lead_activities (organization_id, lead_id, source_module, type, payload)
       values ('${org(n)}','${lead}','crm','stage_changed',
         jsonb_build_object('from_stage_id','${from}','to_stage_id',${stageId(n, slug)}));`);
};
const read = (lead: string) =>
  lastLine(sql(`select status||'|'||(closed_at is not null) from public.crm_leads where id='${lead}';`));
const marked = (n: number) =>
  lastLine(sql(`select count(*) from public.crm_stages where organization_id='${org(n)}' and keeps_won;`));
const rerun = () => sql(readFileSync(MIGRATION, "utf8"));

beforeAll(() => {
  createOrg(1, "en");
  createOrg(2, "pt-BR");
  createOrg(3, "es");
});

describe("post-sale stages", () => {
  it.each([1, 2, 3])("new organization %i: the sale stays won up to after-sales", (n) => {
    const lead = newLead(n, 1);
    move(n, lead, "pago");
    const wonAt = lastLine(sql(`select closed_at from public.crm_leads where id='${lead}';`));
    for (const slug of ["em_separacao", "enviado", "entregue", "pos_venda"]) {
      move(n, lead, slug);
      expect(read(lead)).toBe("won|true");
    }
    expect(lastLine(sql(`select closed_at from public.crm_leads where id='${lead}';`))).toBe(wonAt);
    move(n, lead, "aguardando_pagamento");
    expect(read(lead)).toBe("open|false");
  });

  it("an open deal entering fulfilment stays open", () => {
    const lead = newLead(1, 2);
    move(1, lead, "em_separacao");
    expect(read(lead)).toBe("open|false");
  });

  it("upgrade: the untouched funnel is marked, a changed one is not", () => {
    createOrg(4, "en");
    createOrg(5, "en");
    sql(`update public.crm_stages set keeps_won=null where organization_id in ('${org(4)}','${org(5)}');
         update public.crm_stages set name='Kitchen' where organization_id='${org(5)}' and slug='em_separacao';`);
    rerun();
    expect([marked(4), marked(5)]).toEqual(["4", "0"]);
  });

  it("upgrade: a sale reopened by moving to fulfilment is restored without firing automations", () => {
    createOrg(6, "en");
    sql(`update public.crm_stages set keeps_won=null where organization_id='${org(6)}';`);
    const advanced = newLead(6, 1);
    const reopened = newLead(6, 2);
    const reopenedThenShipped = newLead(6, 3);
    const sentBack = newLead(6, 4);
    for (const slug of ["pago", "em_separacao", "aguardando_pagamento", "enviado"]) appMove(6, sentBack, slug);
    appMove(6, advanced, "pago");
    appMove(6, advanced, "em_separacao");
    appMove(6, advanced, "enviado");
    // A real reopening (back to awaiting payment) is nobody's defect, even if it ships later.
    appMove(6, reopened, "pago");
    appMove(6, reopened, "aguardando_pagamento");
    appMove(6, reopenedThenShipped, "pago");
    appMove(6, reopenedThenShipped, "aguardando_pagamento");
    appMove(6, reopenedThenShipped, "em_separacao");
    expect(read(advanced)).toBe("open|false");
    sql(`update public.event_log set status='done' where organization_id='${org(6)}';`);
    rerun();
    expect(read(advanced)).toBe("won|true");
    expect(read(reopened)).toBe("open|false");
    expect(read(reopenedThenShipped)).toBe("open|false");
    expect(read(sentBack)).toBe("open|false");
    expect(lastLine(sql(`select count(*) from public.event_log where organization_id='${org(6)}' and status='pending';`))).toBe("0");
  });

  it("upgrade: a sale reopened by archiving its won stage returns to the current won stage", () => {
    createOrg(7, "en");
    const lead = newLead(7, 1);
    move(7, lead, "pago");
    sql(`update public.crm_stages set is_won=false, is_archived=false where id=${stageId(7, "pago")};
         update public.crm_stages set is_won=true where id=${stageId(7, "entregue")};`);
    const from = lastLine(sql(`select ${stageId(7, "pago")};`));
    const to = lastLine(sql(`select ${stageId(7, "aguardando_pagamento")};`));
    move(7, lead, "aguardando_pagamento");
    sql(`update public.crm_stages set is_archived=true where id='${from}';
         insert into public.crm_lead_activities (organization_id, lead_id, source_module, type, payload)
         values ('${org(7)}','${lead}','crm','stage_changed',
           jsonb_build_object('from_stage_id','${from}','to_stage_id','${to}','stage_archived',true));`);
    rerun();
    expect(read(lead)).toBe("won|true");
    expect(lastLine(sql(`select s.slug from public.crm_leads l join public.crm_stages s on s.id=l.stage_id where l.id='${lead}';`))).toBe("entregue");
  });

  it("the onboarding board keeps the mark on the post-sale columns it keeps", () => {
    createOrg(8, "en");
    const pipeline = lastLine(sql(`select id from public.crm_pipelines where organization_id='${org(8)}' and slug='pedidos';`));
    const columns = JSON.stringify([
      { nome: "Paid", slug: "paid", position: 1000, is_won: true, is_lost: false },
      { nome: "Shipped", slug: "shipped", position: 2000, is_won: false, is_lost: false },
      { nome: "Fitting", slug: "fitting", position: 3000, is_won: false, is_lost: false, keeps_won: true },
      { nome: "New", slug: "new", position: 4000, is_won: false, is_lost: false },
      { nome: "Cancelled", slug: "cancelled", position: 5000, is_won: false, is_lost: true, keeps_won: true },
    ]);
    sql(`select public.fn_aplicar_quadro_do_onboarding('${org(8)}','${pipeline}','Orders','pedidos','${columns}'::jsonb);`);
    expect(
      lastLine(sql(`select string_agg(name, ',' order by position) from public.crm_stages where organization_id='${org(8)}' and keeps_won;`)),
    ).toBe("Shipped,Fitting");
  });
});
