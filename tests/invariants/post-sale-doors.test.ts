/** The doors into a won order: automations, a second purchase, and every reader of post-sale work. */
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PATCH as patchNotice } from "@/app/api/v1/ai/inbox/[id]/route";
import { POST as resolveAll } from "@/app/api/v1/ai/inbox/resolve-all/route";
import { GET as listNotices } from "@/app/api/v1/ai/inbox/route";
import { moveLeadHandler } from "@/app/api/v1/leads/_handler";
import { POST as capture } from "@/app/api/v1/webhooks/in/[token]/route";
import { carregarFatosDoCrmDoContato } from "@/lib/agent-engine/agent/fatos-do-crm-do-contato";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { getAction } from "@/lib/automation/actions";
import "@/lib/automation/actions/register-all";
import { resolveAlvoDoRetorno } from "@/lib/followup/retorno-crm";
import { registrarTrocaDeComando } from "@/lib/inbox/atividade-de-comando";
import { emitAgentActivityForContact } from "@/lib/leads/agent-activity";
import { etiquetarNegocioComProdutoApresentado } from "@/lib/leads/etiqueta-do-produto-apresentado";
import { arquivarEtapa, type DepsDeEtapa } from "@/lib/leads/stage-operations";

import { pgComoSupabase } from "../pg-como-supabase";
import { lastLine, sql } from "./gov-helpers";

const h = vi.hoisted(() => ({ db: null as unknown, session: null as unknown, audits: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: async () => h.session }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.db }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.db }));
vi.mock("@/lib/audit", () => ({
  isServiceRoleConfigured: () => false,
  audit: vi.fn(async (entry: Record<string, unknown>) => void h.audits.push(entry)),
}));
// PostgREST answers timestamps as text: a Date would drop the microseconds the move compares.
pg.types.setTypeParser(1184, (value) => value);
const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT),
  user: "postgres",
  password: process.env.TEST_DB_PASSWORD ?? "postgres",
  database: "postgres",
  max: 4,
});
const db = pgComoSupabase(pool);
h.db = db;

const ORG = "eeee9855-0000-4000-8000-000000000001";
const RULE = "eeee9855-0000-4000-8000-000000000002";
const SOURCE = "eeee9855-0000-4000-8000-000000000003";
const TOKEN = "post-sale-doors-token-1";
const id = (n: number) => `eeee9855-0000-4000-8000-000000001${String(n).padStart(3, "0")}`;
const one = (query: string) => lastLine(sql(query));
const stage = (slug: string) =>
  one(`select id from public.crm_stages where organization_id='${ORG}' and slug='${slug}';`);
const pipeline = () => one(`select pipeline_id from public.crm_stages where organization_id='${ORG}' and slug='pago';`);
const slugOf = (lead: string) =>
  one(`select s.slug||'|'||l.status from public.crm_leads l join public.crm_stages s on s.id=l.stage_id where l.id='${lead}';`);

function contact(n: number, extra = "null"): string {
  sql(`insert into public.contacts (id, organization_id, name, phone_number)
       values ('${id(n)}','${ORG}','c${n}', ${extra});`);
  return id(n);
}
/** A sale already paid and now in `slug`, a post-sale column. */
function order(n: number, contactId: string, slug = "enviado"): string {
  sql(`insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id, value_cents)
       select '${id(n)}','${ORG}', pipeline_id, id, 'order ${n}', '${contactId}', 100 from public.crm_stages
        where organization_id='${ORG}' and slug='pago';
       update public.crm_leads set stage_id='${stage(slug)}' where id='${id(n)}';`);
  return id(n);
}
const dealsOf = (contactId: string) =>
  Number(one(`select count(*) from public.crm_leads where organization_id='${ORG}' and contact_id='${contactId}';`));
const ruleCtx: HandlerCtx = { organization_id: ORG, actor: { type: "webhook_source", id: RULE }, requestId: `rule:${RULE}` };
const runRule = (context: Record<string, unknown>, slug: string, event = "lead.tag_added", config: object = {}) =>
  getAction("create_or_move_lead")!.execute(
    { admin: db, organizationId: ORG, ruleId: RULE, event: { event_type: event, entity_id: null }, context } as never,
    { pipeline_id: pipeline(), stage_id: stage(slug), ...config },
  );

beforeAll(() => {
  sql(`insert into public.organizations (id, slug, legal_name, display_name, locale, timezone)
       values ('${ORG}','doors9855','d','d','en','America/Sao_Paulo');`);
  sql(`insert into public.webhook_sources (id, organization_id, name, path_token, default_pipeline_id, default_stage_id, reuse_open_lead_on_capture)
       values ('${SOURCE}','${ORG}','Shop','${TOKEN}','${pipeline()}','${stage("pago")}', true);`);
});
afterAll(() => pool.end());

describe("automations and a won order (T1, T10)", () => {
  it("no automation takes it out of the sale; after-sales moves and source facts still do", async () => {
    const lead = order(1, contact(101));
    await expect(moveLeadHandler(db, ruleCtx, lead, { to_stage_id: stage("carrinho_abandonado") })).rejects.toMatchObject({ status: 409 });
    await expect(moveLeadHandler(db, ruleCtx, lead, { to_stage_id: stage("cancelado"), lost_reason: "other" })).rejects.toMatchObject({ status: 409 });
    expect(slugOf(lead)).toBe("enviado|won");
    await moveLeadHandler(db, ruleCtx, lead, { to_stage_id: stage("entregue") });
    expect(slugOf(lead)).toBe("entregue|won");
    await moveLeadHandler(db, ruleCtx, lead, { to_stage_id: stage("cancelado"), lost_reason: "other", fatoExterno: true });
    expect(slugOf(lead)).toBe("cancelado|lost");
  });

  it("a rule with the deal in hand fails and leaves it", async () => {
    const lead = order(2, contact(102));
    const row = JSON.parse(one(`select row_to_json(l) from public.crm_leads l where id='${lead}';`)) as object;
    const result = await runRule({ lead: row }, "carrinho_abandonado");
    expect(result.status).toBe("failed");
    expect(slugOf(lead)).toBe("enviado|won");
  });

  it("a rule records the loss of a won sale, unless only time passed (U2)", async () => {
    const lead = order(4, contact(104));
    const row = () => JSON.parse(one(`select row_to_json(l) from public.crm_leads l where id='${lead}';`)) as object;
    for (const timer of ["lead.stage_stale", "lead.silent_for", "lead.date_field_due"]) {
      const refused = await runRule({ lead: row() }, "cancelado", timer, { lost_reason: "other" });
      expect(refused).toMatchObject({ status: "failed", error: "state_conflict" });
    }
    expect(slugOf(lead)).toBe("enviado|won");
    // A reason does not open any other stage: the door is for a loss, and this stage is not one.
    expect(await runRule({ lead: row() }, "carrinho_abandonado", "lead.tag_added", { lost_reason: "other" })).toMatchObject({ error: "state_conflict" });
    const done = await runRule({ lead: row() }, "cancelado", "lead.tag_added", { lost_reason: "other" });
    expect(done.detail).toEqual({ moved: lead, reason: "venda_passou_a_perdida" });
    expect(slugOf(lead)).toBe("cancelado|lost");
  });

  it("a contact rule to an after-sales column advances the order, to an open one starts a new deal", async () => {
    const who = contact(103);
    const lead = order(3, who);
    expect((await runRule({ contact: { id: who } }, "entregue")).detail).toEqual({ moved: lead });
    expect([slugOf(lead), dealsOf(who)]).toEqual(["entregue|won", 1]);
    await runRule({ contact: { id: who } }, "aguardando_pagamento");
    expect([slugOf(lead), dealsOf(who)]).toEqual(["entregue|won", 2]);
  });
});

describe("a second purchase through the capture (route.ts)", () => {
  const send = async (body: Record<string, unknown>) => {
    const res = await capture(
      new NextRequest(`http://localhost/api/v1/webhooks/in/${TOKEN}`, {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
      }),
      { params: Promise.resolve({ token: TOKEN }) },
    );
    return { status: res.status, body: (await res.json()) as { data?: { lead_id?: string | null } } };
  };
  const titleOf = (lead: string) => one(`select title from public.crm_leads where id='${lead}';`);
  const buyer = (n: number, phone: string) => {
    const who = contact(n, `'${phone}'`);
    const lead = order(n + 100, who);
    sql(`update public.crm_leads set external_id='order-${n}', webhook_source_id='${SOURCE}', source='webhook' where id='${lead}';`);
    return { who, lead };
  };

  it("another order id opens a new deal and leaves the order in fulfilment as it was", async () => {
    const { who, lead } = buyer(201, "+5511988880201");
    const sent = await send({ name: "Table", phone: "+5511988880201", external_id: "order-second" });
    expect(sent.status).toBeLessThan(300);
    expect(sent.body.data?.lead_id).not.toBe(lead);
    expect([titleOf(lead), slugOf(lead), dealsOf(who)]).toEqual(["order 301", "enviado|won", 2]);
  });

  it("an id the order never had is a second purchase too", async () => {
    const { who, lead } = buyer(205, "+5511988880205");
    sql(`update public.crm_leads set external_id=null where id='${lead}';`);
    const sent = await send({ name: "Lamp", phone: "+5511988880205", external_id: "order-first-time" });
    expect(sent.body.data?.lead_id).not.toBe(lead);
    expect([titleOf(lead), slugOf(lead), dealsOf(who)]).toEqual(["order 305", "enviado|won", 2]);
  });

  it("without an id, the form after the purchase updates the same card", async () => {
    const { who, lead } = buyer(202, "+5511988880202");
    expect((await send({ name: "Chair", phone: "+5511988880202" })).body.data?.lead_id).toBe(lead);
    expect([slugOf(lead), dealsOf(who)]).toEqual(["enviado|won", 1]);
  });

  it("with the same id, the resend updates and does not move the won card (T2)", async () => {
    const { who, lead } = buyer(203, "+5511988880203");
    // A column further along that is neither won nor after-sales: moving there would reopen the sale.
    sql(`insert into public.crm_stages (organization_id, pipeline_id, name, slug, position)
         values ('${ORG}','${pipeline()}','Claims','claims', 99000);
         update public.webhook_sources set update_existing_lead_on_capture=true where id='${SOURCE}';`);
    const sent = await send({ name: "Sofa", phone: "+5511988880203", external_id: "order-203", stage: "Claims" });
    expect(sent.body.data?.lead_id).toBe(lead);
    expect([slugOf(lead), dealsOf(who)]).toEqual(["enviado|won", 1]);
  });

  it("a resend asking for a later after-sales column advances the won order", async () => {
    const { who, lead } = buyer(206, "+5511988880206");
    sql(`update public.webhook_sources set update_existing_lead_on_capture=true where id='${SOURCE}';`);
    const sent = await send({ name: "Desk", phone: "+5511988880206", external_id: "order-206", stage: "Delivered" });
    expect(sent.body.data?.lead_id).toBe(lead);
    expect([slugOf(lead), dealsOf(who)]).toEqual(["entregue|won", 1]);
  });

  it("a Hotmart event that only updates still finds the card", async () => {
    const { who, lead } = buyer(204, "+5511988880204");
    sql(`update public.crm_leads set external_id=null where id='${lead}';`);
    const sent = await send({
      id: "evt-1",
      event: "PURCHASE_REFUNDED",
      version: "2.0.0",
      data: {
        buyer: { name: "Buyer", email: "b204@example.com", checkout_phone: "+5511988880204" },
        purchase: { transaction: "HP-NEW", status: "REFUNDED" },
        product: { name: "Course" },
      },
    });
    expect(sent.body.data?.lead_id).toBe(lead);
    expect(dealsOf(who)).toBe(1);
  });
});

describe("every reader of post-sale work finds the order (T4)", () => {
  let who: string;
  let lead: string;
  beforeAll(() => {
    who = contact(401);
    lead = order(402, who);
  });
  const activities = (type: string) =>
    Number(one(`select count(*) from public.crm_lead_activities where lead_id='${lead}' and type='${type}';`));

  it("the scheduled return", async () => {
    expect(await resolveAlvoDoRetorno(db, ORG, { contactId: who })).toMatchObject({ alvo: { leadId: lead } });
  });

  it("the change of who is in command", async () => {
    await registrarTrocaDeComando({
      supabase: db,
      organizationId: ORG,
      conversationId: id(499),
      contactId: who,
      tipo: "conversation_ai_paused",
      actor: { type: "user", id: id(498) },
    } as never);
    expect(activities("conversation_ai_paused")).toBe(1);
  });

  it("the activity of the agent", async () => {
    const result = await emitAgentActivityForContact({
      pool,
      organizationId: ORG,
      contactId: who,
      type: "handoff_initiated",
      sourceModule: "ai",
      actor: { type: "ai_agent", id: id(497) },
    } as never);
    expect(result).toMatchObject({ routed: true, leadId: lead });
  });

  it("the facts given to the agent", async () => {
    const read = await carregarFatosDoCrmDoContato(pool, ORG, who);
    expect(JSON.stringify(read)).toContain("Shipped");
  });

  it("the label of the product shown (T11)", async () => {
    const result = await etiquetarNegocioComProdutoApresentado(pool, { organizationId: ORG, contactId: who, codigo: "sofa-1" });
    expect(result).toMatchObject({ etiquetou: true, leadId: lead });
  });
});

describe("archiving a column in parts (T4, T7)", () => {
  const deps = (supabase: unknown): DepsDeEtapa =>
    ({ supabase, organizationId: ORG, actor: { type: "user", id: id(600) }, requestId: "req-parts" }) as never;

  it("moves 1600 deals in four parts, each one audited", async () => {
    sql(`insert into public.crm_leads (organization_id, pipeline_id, stage_id, title)
         select s.organization_id, s.pipeline_id, s.id, 'bulk' from public.crm_stages s, generate_series(1, 1600)
          where s.id='${stage("carrinho_abandonado")}';`);
    const column = stage("carrinho_abandonado");
    h.audits.length = 0;
    const result = await arquivarEtapa(deps(db), {
      pipelineId: pipeline(),
      stageId: column,
      destinoId: stage("aguardando_pagamento"),
    });
    expect(result.negociosMovidos).toBeGreaterThanOrEqual(1600);
    expect(one(`select count(*) from public.crm_leads where stage_id='${column}';`)).toBe("0");
    const moved = h.audits.map((a) => (a.metadata as { negocios_movidos: number }).negocios_movidos);
    expect(moved.length).toBe(4);
    expect(moved.reduce((a, b) => a + b, 0)).toBe(result.negociosMovidos);
  }, 120_000);

  /** The real client, with `fn_arquivar_etapa` answering what `answer` says. */
  const stubbed = (answer: (call: number) => { data: unknown; error: unknown }) => {
    let calls = 0;
    return { from: db.from.bind(db), rpc: async () => answer(++calls) };
  };

  it("says how many went and how many are left when a later part fails (T7)", async () => {
    const column = stage("aguardando_pagamento");
    // What is really still in the column, not the count taken before the first part.
    const left = Number(one(`select count(*) from public.crm_leads where stage_id='${column}';`));
    expect(left).toBeGreaterThan(1);
    const part = { data: { moved: [{ id: id(402), contact_id: null, to: column }], done: false }, error: null };
    const failing = stubbed((call) => (call < 2 ? part : { data: null, error: { message: "boom" } }));
    h.audits.length = 0;
    await expect(
      arquivarEtapa(deps(failing), { pipelineId: pipeline(), stageId: column, destinoId: stage("em_separacao") }),
    ).rejects.toMatchObject({ details: { movidos: 1, faltam: left }, message: expect.stringContaining(`faltam ${left}.`) });
    expect(h.audits.length).toBe(1);

    const gone = stubbed((call) => (call < 2 ? part : { data: null, error: { message: "destination_required" } }));
    await expect(
      arquivarEtapa(deps(gone), { pipelineId: pipeline(), stageId: column, destinoId: stage("em_separacao") }),
    ).rejects.toMatchObject({ status: 422, details: { precisa_destino: true } });
  });

  it("stops instead of looping when the column never empties", async () => {
    const column = stage("aguardando_pagamento");
    let calls = 0;
    const endless = stubbed((call) => ((calls = call), { data: { moved: [], done: false }, error: null }));
    await expect(
      arquivarEtapa(deps(endless), { pipelineId: pipeline(), stageId: column, destinoId: stage("em_separacao") }),
    ).rejects.toMatchObject({ status: 500 });
    expect(calls).toBeLessThan(20);
  });
});

describe("a restored sale whose value differs (T3, T5, T6)", () => {
  const org = "eeee9855-0000-4000-8000-000000000020";
  const at = (slug: string) => `(select id from public.crm_stages where organization_id='${org}' and slug='${slug}')`;
  const appMove = (lead: string, slug: string) => {
    const from = one(`select stage_id from public.crm_leads where id='${lead}';`);
    sql(`update public.crm_leads set stage_id=${at(slug)} where id='${lead}';`);
    sql(`insert into public.crm_lead_activities (organization_id, lead_id, source_module, type, payload)
         values ('${org}','${lead}','crm','stage_changed', jsonb_build_object('from_stage_id','${from}','to_stage_id',${at(slug)}));`);
  };

  it("tells the administration in the app, with the month of the company's time zone", () => {
    const lead = "eeee9855-0000-4000-8000-000000002001";
    sql(`insert into public.organizations (id, slug, legal_name, display_name, locale, timezone)
         values ('${org}','doors9856','e','e','en','America/Sao_Paulo');
         update public.crm_stages set keeps_won=null where organization_id='${org}';
         insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, value_cents, currency)
         select '${lead}', '${org}', s.pipeline_id, s.id, 'Sofa', 140000, 'BRL' from public.crm_stages s where s.id=${at("carrinho_abandonado")};`);
    appMove(lead, "pago");
    appMove(lead, "em_separacao");
    // Won on 1 December 01:00 UTC, which is still November for this company.
    sql(`update public.event_log set created_at='2025-12-01T01:00:00Z' where organization_id='${org}' and event_type='lead.won';
         update public.crm_leads set value_cents=null where id='${lead}';`);
    const migration = readFileSync("supabase/migrations/20261223090300_9813_post_sale_stages_keep_the_sale.sql", "utf8");
    sql(migration);
    sql(migration);
    expect(one(`select reason from public.crm_lead_activities where lead_id='${lead}' and type='data_repaired';`)).toMatch(
      /Won at: 1400\.00 \(currency not recorded\); Month: 11\/2025$/,
    );
    expect(one(`select count(*)||'|'||min(title)||'|'||min(body)||'|'||min(ref_kind)||'|'||min(status)
                  from public.agent_inbox_items where organization_id='${org}';`)).toBe(
      "1|Restored sales: check the value|The value of these sales differs from the value they were won at. Open each one: its history shows both.|money_repair|open",
    );
    const cited = () => one(`select negocios::text from public.agent_inbox_items where organization_id='${org}';`);
    expect(JSON.parse(cited())).toEqual([{ id: lead }]);
    // A notice an earlier build wrote with the title is rewritten by the next run.
    sql(`update public.agent_inbox_items set body='Sofa: Won at 1400.00', negocios='[]' where organization_id='${org}';`);
    sql(migration);
    expect(one(`select body from public.agent_inbox_items where organization_id='${org}';`)).not.toContain("Sofa");
    expect(JSON.parse(cited())).toEqual([{ id: lead }]);
  });

  it("only who administers the company reads that notice", () => {
    const seen = (role: string, n: number) => {
      const user = `eeee9855-0000-4000-8000-00000000300${n}`;
      sql(`insert into auth.users (id, email) values ('${user}','doors${n}@invariant.test');
           insert into public.user_organizations (user_id, organization_id, role) values ('${user}','${org}','${role}');`);
      return one(`set role authenticated;
                  select set_config('request.jwt.claims', '{"sub":"${user}"}', false);
                  select count(*) from public.agent_inbox_items where organization_id='${org}';`);
    };
    expect([seen("agent", 1), seen("admin", 2)]).toEqual(["0", "1"]);
  });

  // The routes read with the service key: the policy above does not protect them.
  it("an attendant cannot see, reopen or close it through the Central; who administers can (U1)", async () => {
    const notice = one(`select id from public.agent_inbox_items where organization_id='${org}';`);
    const status = () => one(`select status from public.agent_inbox_items where id='${notice}';`);
    const as = (role: "agent" | "admin") => {
      h.session = { ok: true, org: { orgId: org, role }, // The users the policy test above created.
        user: { id: `eeee9855-0000-4000-8000-00000000300${role === "agent" ? 1 : 2}`, idioma: "en", is_platform_admin: false } };
    };
    const listed = async () => {
      const res = await listNotices(new NextRequest("http://localhost/api/v1/ai/inbox"));
      const body = (await res.json()) as { data: { items: Array<{ id: string }>; open_count: number } };
      expect(res.status, JSON.stringify(body)).toBe(200);
      return body;
    };
    const patch = (next: string) =>
      patchNotice(
        new NextRequest(`http://localhost/api/v1/ai/inbox/${notice}`, { method: "PATCH", body: JSON.stringify({ status: next }) }),
        { params: Promise.resolve({ id: notice }) },
      );

    as("agent");
    expect((await listed()).data).toMatchObject({ items: [], open_count: 0 });
    expect([(await patch("open")).status, (await patch("resolved")).status]).toEqual([404, 404]);
    expect((await (await resolveAll()).json()).data).toEqual({ resolved_count: 0 });
    expect(status()).toBe("open");

    as("admin");
    const seen = (await listed()).data;
    expect([seen.open_count, seen.items.map((i) => i.id)]).toEqual([1, [notice]]);
    expect((await patch("resolved")).status).toBe(200);
    expect(status()).toBe("resolved");
  });
});
