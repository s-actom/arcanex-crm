/** Independent review of the money package: each case below failed on the reviewed commits. */
import { execFile, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const file = (name: string) => `supabase/migrations/202612230${name}.sql`;
const M9812 = file("90200_9812_outcome_change_redates_the_deal");
const M9813 = file("90300_9813_post_sale_stages_keep_the_sale");
const M9814 = file("90400_9814_repair_deal_money_rows");
const rerun = (path: string) => sql(readFileSync(path, "utf8"));
/** The notices (`raise warning`) an update prints for whoever runs it. */
const warnings = (path: string) =>
  spawnSync(
    "docker",
    ["exec", "-i", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-f", "-"],
    { input: readFileSync(path, "utf8"), encoding: "utf8" },
  ).stderr;
const one = (query: string) => lastLine(sql(query));
const ORG = "eeee9900-0000-4000-8000-000000000001";
const OTHER = "eeee9900-0000-4000-8000-000000000002";
const ACCOUNT = "eeee9900-0000-4000-8000-000000000003";
const id = (n: number) => `eeee9900-0000-4000-8000-000000001${String(n).padStart(3, "0")}`;
const stage = (slug: string) => `(select id from public.crm_stages where organization_id='${ORG}' and slug='${slug}')`;
const pipeline = () => one(`select pipeline_id from public.crm_stages where organization_id='${ORG}' and slug='pago';`);
const newLead = (n: number, slug = "carrinho_abandonado") => {
  sql(`insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title)
       select '${id(n)}','${ORG}', pipeline_id, id, 'deal' from public.crm_stages where organization_id='${ORG}' and slug='${slug}';`);
  return id(n);
};
const move = (lead: string, slug: string) => sql(`update public.crm_leads set stage_id=${stage(slug)} where id='${lead}';`);
/** A second psql session running beside the current one. */
const session = (script: string) =>
  new Promise<string>((resolve, reject) => {
    const child = execFile(
      "docker",
      ["exec", "-i", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
      (error, stdout, stderr) => (error ? reject(new Error(stderr)) : resolve(stdout.trim())),
    );
    child.stdin!.end(script);
  });
const pause = () => new Promise((resolve) => setTimeout(resolve, 900));
const archive = (slug: string, destination: string) =>
  `select jsonb_array_length(public.fn_arquivar_etapa('${ORG}', '${pipeline()}', ${stage(slug)}, ${stage(destination)}, 'user', 5000)->'moved');`;
const event = (lead: string, type: string, at: string) =>
  sql(`insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload, status, created_at)
       values ('${ORG}','${type}','lead','${lead}', jsonb_build_object('lead_id','${lead}'), 'done', ${at});`);

beforeAll(() => {
  sql(`select public.fn_financeiro_provisionar();
       insert into public.organizations (id, slug, legal_name, display_name, locale, currency)
       values ('${ORG}','rv9900','r','r','pt-PT','EUR'), ('${OTHER}','rv9901','o','o','en','EUR');
       insert into public.financial_accounts (id, organization_id, name) values ('${ACCOUNT}','${ORG}','Till');`);
});

describe("archiving a column (A1, A7)", () => {
  it("decides over 1050 deals and sees a sale recorded by another session meanwhile", async () => {
    sql(`insert into public.crm_leads (organization_id, pipeline_id, stage_id, title)
         select s.organization_id, s.pipeline_id, s.id, 'bulk' from public.crm_stages s, generate_series(1, 1050)
          where s.organization_id='${ORG}' and s.slug='carrinho_abandonado';`);
    const paid = newLead(1);
    const first = session(`begin; update public.crm_leads set stage_id=${stage("pago")} where id='${paid}'; select pg_sleep(3); commit;`);
    await pause();
    const second = session(archive("carrinho_abandonado", "aguardando_pagamento"));
    await first;
    expect(lastLine(await second)).toBe("1050");
    expect(one(`select status from public.crm_leads where id='${paid}';`)).toBe("won");
    expect(one(`select count(*) from public.crm_leads where organization_id='${ORG}' and title='bulk' and status='open' and stage_id=${stage("aguardando_pagamento")};`)).toBe("1050");
  }, 120_000);

  it("keeps sales won and sends them to the post-sale destination that was chosen", () => {
    const lead = newLead(2, "pago");
    move(lead, "em_separacao");
    sql(archive("em_separacao", "enviado"));
    expect(one(`select status||'|'||(stage_id=${stage("enviado")}) from public.crm_leads where id='${lead}';`)).toBe("won|true");
  });

  it("is not executable by anon", () => {
    expect(one(`select has_function_privilege('anon','public.fn_arquivar_etapa(uuid,uuid,uuid,uuid,text,integer)','execute');`)).toBe("f");
  });
});

describe("post-sale mark (A2)", () => {
  it("stays off after the company said no, through two updates, in a funnel still the stock one", () => {
    const org = "eeee9900-0000-4000-8000-000000000004";
    const mark = () => one(`select keeps_won from public.crm_stages where organization_id='${org}' and slug='entregue';`);
    sql(`insert into public.organizations (id, slug, legal_name, display_name, locale) values ('${org}','rv9904','a','a','pt-BR');
         update public.crm_stages set keeps_won=false where organization_id='${org}' and slug='entregue';`);
    rerun(M9813);
    rerun(M9813);
    expect(mark()).toBe("f");
  });
});

describe("archiving in parts and in parallel (B2, B3, B4)", () => {
  const org = (n: number) => `eeee9900-0000-4000-8000-00000000001${n}`;
  const at = (n: number, slug: string) => `(select id from public.crm_stages where organization_id='${org(n)}' and slug='${slug}')`;
  const call = (n: number, from: string, to: string, limit = 500) =>
    `select public.fn_arquivar_etapa('${org(n)}', (select pipeline_id from public.crm_stages where id=${at(n, from)}),
       ${at(n, from)}, ${at(n, to)}, 'user', ${limit});`;
  const create = (n: number, slug: string, deals: number) =>
    sql(`insert into public.organizations (id, slug, legal_name, display_name, locale) values ('${org(n)}','rv991${n}','b','b','en')
           on conflict do nothing;
         insert into public.crm_leads (organization_id, pipeline_id, stage_id, title)
         select s.organization_id, s.pipeline_id, s.id, 'part' from public.crm_stages s, generate_series(1, ${deals})
          where s.id=${at(n, slug)};`);
  const stranded = (n: number) =>
    one(`select count(*) from public.crm_leads l join public.crm_stages s on s.id=l.stage_id
          where l.organization_id='${org(n)}' and s.is_archived;`);

  it("moves a part at a time and archives only when the column is empty", () => {
    create(1, "carrinho_abandonado", 5);
    const step = () => one(`select jsonb_array_length(r->'moved')||'|'||(r->>'done') from (${call(1, "carrinho_abandonado", "aguardando_pagamento", 2).slice(0, -1)} as r) t;`);
    const archived = () => one(`select is_archived from public.crm_stages where id=${at(1, "carrinho_abandonado")};`);
    expect([step(), archived()]).toEqual(["2|false", "f"]);
    expect([step(), archived()]).toEqual(["2|false", "f"]);
    expect([step(), archived()]).toEqual(["1|true", "t"]);
  });

  it("does not move deals into a column another session is archiving", async () => {
    create(2, "carrinho_abandonado", 2);
    const first = session(`begin; ${call(2, "aguardando_pagamento", "em_separacao")} select pg_sleep(3); commit;`);
    await pause();
    await expect(session(call(2, "carrinho_abandonado", "aguardando_pagamento"))).rejects.toThrow(/destination_required/);
    await first;
    expect(stranded(2)).toBe("0");
  }, 30_000);

  it("waits for an outcome being written on a deal of the column before deciding", async () => {
    create(3, "carrinho_abandonado", 1);
    sql(`update public.crm_stages set is_won=false where organization_id='${org(3)}';`);
    const writer = session(`begin; update public.crm_leads set status='won', closed_at=now() where organization_id='${org(3)}'; select pg_sleep(3); commit;`);
    await pause();
    await expect(session(call(3, "carrinho_abandonado", "aguardando_pagamento"))).rejects.toThrow(/no_won_stage/);
    await writer;
  }, 30_000);
});

describe("sale lines (A3, A6, A12)", () => {
  const sale = (n: number, org = ORG) =>
    sql(`insert into public.sales (id, organization_id, number) values ('${id(n)}','${org}',${990000 + n});`);
  const line = (n: number, saleN: number, org = ORG) =>
    `insert into public.sale_items (id, organization_id, sale_id, description, unit_price_cents, total_cents)
     values ('${id(n)}','${org}','${id(saleN)}','l',100,100);`;

  it("a line of a closed sale cannot be moved to an open one by the API role", () => {
    sale(10); sale(11); sql(line(12, 10));
    sql(`update public.sales set status='cancelled', cancelled_at=now() where id='${id(10)}';`);
    expect(() => sql(`set role service_role; update public.sale_items set sale_id='${id(11)}' where id='${id(12)}';`)).toThrow(/sale_not_open/);
  });

  it("a line cannot belong to another company than its sale, whoever writes", () => {
    sale(13);
    expect(() => sql(line(14, 13, OTHER))).toThrow(/sale_of_other_organization/);
  });

  it("a line being written holds the sale open until it commits", async () => {
    sale(15);
    const writer = session(`begin; set local role service_role; ${line(16, 15)} select pg_sleep(3); commit;`);
    await pause();
    expect(() => sql(`set lock_timeout='500ms'; update public.sales set status='cancelled', cancelled_at=now() where id='${id(15)}';`)).toThrow(/lock timeout/);
    await writer;
  }, 30_000);
});

describe("restored sales", () => {
  const org = "eeee9900-0000-4000-8000-000000000020";
  const at = (slug: string) => `(select id from public.crm_stages where organization_id='${org}' and slug='${slug}')`;
  const appMove = (lead: string, slug: string) => {
    const from = one(`select stage_id from public.crm_leads where id='${lead}';`);
    sql(`update public.crm_leads set stage_id=${at(slug)} where id='${lead}';`);
    sql(`insert into public.crm_lead_activities (organization_id, lead_id, source_module, type, payload)
         values ('${org}','${lead}','crm','stage_changed', jsonb_build_object('from_stage_id','${from}','to_stage_id',${at(slug)}));`);
  };

  it("keeps the edited value, shows the won one, records the lost reason and names what differs", () => {
    const edited = "eeee9900-0000-4000-8000-000000002001";
    const same = "eeee9900-0000-4000-8000-000000002002";
    sql(`insert into public.organizations (id, slug, legal_name, display_name, locale) values ('${org}','rv9920','c','c','en');
         update public.crm_stages set keeps_won=null where organization_id='${org}';
         insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, value_cents, currency)
         select v.id::uuid, '${org}', s.pipeline_id, s.id, 'deal', 140000, 'BRL'
           from public.crm_stages s, (values ('${edited}'), ('${same}')) v(id) where s.id=${at("carrinho_abandonado")};`);
    const unproven = () => Number(/(\d+) dates older/.exec(warnings(M9812))?.[1] ?? 0);
    const before = unproven();
    for (const lead of [edited, same]) {
      appMove(lead, "pago");
      appMove(lead, "em_separacao");
    }
    sql(`update public.crm_leads set value_cents=777, lost_reason='price' where id='${edited}';`);
    const notice = warnings(M9813);
    expect(one(`select status||'|'||value_cents from public.crm_leads where id='${edited}';`)).toBe("won|777");
    const line = one(`select reason from public.crm_lead_activities where lead_id='${edited}' and type='data_repaired';`);
    expect(line).toMatch(/Current value: 7\.77 BRL; Won at: 1400\.00 \(currency not recorded\); Month: \d{2}\/\d{4}$/);
    expect(one(`select reason from public.crm_lead_activities where lead_id='${same}' and type='data_repaired';`)).not.toContain("Won at");
    expect(one(`select metadata->'before'->>'lost_reason' from public.api_audit_log where resource_id='${edited}' and action='data.repaired';`)).toBe("price");
    const check = notice.split("\n").filter((l) => l.includes("please check")).join();
    expect(check).toContain(edited);
    expect(check).not.toContain(same);
    expect(unproven()).toBe(before);
  });
});

describe("repairs (A5, A8, A13, A14, A12, A16)", () => {
  it("leaves the previous value in the audit log and on the timeline", () => {
    const lead = newLead(20, "pago");
    sql(`update public.crm_leads set lost_reason='too expensive' where id='${lead}';`);
    rerun(M9812);
    expect(one(`select metadata->'before'->>'lost_reason' from public.api_audit_log where resource_id='${lead}' and action='data.repaired';`)).toBe("too expensive");
    expect(one(`select reason from public.crm_lead_activities where lead_id='${lead}' and type='data_repaired';`))
      .toBe("Motivo de uma perda anterior retirado desta venda ganha: too expensive");
  });

  it("dates a loss after a win by the event that proves it, and keeps a date set by hand", () => {
    const lost = newLead(21);
    sql(`update public.crm_leads set stage_id=${stage("pago")} where id='${lost}';`);
    sql(`update public.crm_leads set status='lost', stage_id=(select id from public.crm_stages where organization_id='${ORG}' and is_lost limit 1), lost_reason='price' where id='${lost}';`);
    sql(`delete from public.event_log where organization_id='${ORG}' and payload->>'lead_id'='${lost}';
         update public.crm_leads set closed_at='2026-11-05' where id='${lost}';`);
    event(lost, "lead.won", "'2026-11-05'");
    event(lost, "lead.lost", "'2026-11-25'");
    const manual = newLead(22, "pago");
    sql(`delete from public.event_log where organization_id='${ORG}' and payload->>'lead_id'='${manual}';
         update public.crm_leads set closed_at='2026-10-01' where id='${manual}';`);
    event(manual, "lead.lost", "'2026-11-05'");
    event(manual, "lead.won", "'2026-11-25'");
    rerun(M9812);
    const day = (lead: string) => one(`select to_char(closed_at,'YYYY-MM-DD') from public.crm_leads where id='${lead}';`);
    expect([day(lost), day(manual)]).toEqual(["2026-11-25", "2026-10-01"]);
  });

  it("does not touch a recurring template a person saved", () => {
    const lead = newLead(23);
    sql(`update public.crm_leads set currency='USD', recurring_value_cents=5000, recurring_period='monthly' where id='${lead}';
         insert into public.recurring_entries (id, organization_id, crm_lead_id, name, account_id, direction, amount_cents, currency, day_of_month)
         select '${id(24)}','${ORG}',id,'Recorrência do negócio','${ACCOUNT}','in',5000,'EUR',extract(day from created_at)::int from public.crm_leads where id='${lead}';
         insert into public.api_audit_log (organization_id, action, resource_type, resource_id)
         values ('${ORG}','financeiro.catalogo_alterado','recurring_entries','${id(24)}');`);
    rerun(M9814);
    expect(one(`select currency from public.recurring_entries where id='${id(24)}';`)).toBe("EUR");
  });

  it("keeps the 20% an invalid stored rate was worth, and says so (B5)", () => {
    const rate = () => one(`select valor from public.platform_config where chave='COBRANCA_COMISSAO_INDICACAO_PERCENTUAL';`);
    const store = (value: string) =>
      sql(`delete from public.platform_config where chave in ('REPAIR_REFERRAL_RATE_DECIDED','COBRANCA_COMISSAO_INDICACAO_PERCENTUAL');
           insert into public.platform_config (chave, valor) values ('COBRANCA_COMISSAO_INDICACAO_PERCENTUAL','${value}');`);
    for (const valid of ["0", "15", "100"]) {
      store(valid);
      rerun(M9814);
      expect(rate()).toBe(valid);
    }
    for (const invalid of ["15%", "150", ""]) {
      store(invalid);
      expect(warnings(M9814)).toContain("invalid referral commission");
      expect(rate()).toBe("20");
    }
  });

  it("writes down the 20% an installation with referrals was seeing, once (TL18)", () => {
    const rate = () => one(`select coalesce((select valor from public.platform_config where chave='COBRANCA_COMISSAO_INDICACAO_PERCENTUAL'),'-');`);
    sql(`delete from public.platform_config where chave in ('REPAIR_REFERRAL_RATE_DECIDED','COBRANCA_COMISSAO_INDICACAO_PERCENTUAL');
         update public.organizations set settings = jsonb_set(coalesce(settings,'{}'::jsonb), '{indicacao}', '{"de":"x"}') where id='${ORG}';`);
    rerun(M9814);
    expect(rate()).toBe("20");
    sql(`delete from public.platform_config where chave='COBRANCA_COMISSAO_INDICACAO_PERCENTUAL';`);
    rerun(M9814);
    expect(rate()).toBe("-");
  });
});
