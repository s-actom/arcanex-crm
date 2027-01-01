import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { OFERECA_A_EQUIPE } from "@/lib/ai/prompts/oferecer-a-equipe";
import { pickToolsFromMcp } from "@/lib/ai/runtime/tools";
import { auditMcpToolCall } from "@/lib/mcp/audit";
import { crmListContactOrders, motivoDoVazioDosPedidos } from "@/lib/mcp/tools/comercio";
import type { McpContext } from "@/lib/mcp/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { processLojaIntegradaOrderCreated } from "@/workers/loja-integrada-order-worker";
import { processNuvemshopOrderCreated } from "@/workers/nuvemshop-order-worker";
import { processYampiEvent } from "@/workers/yampi-order-worker";
import { meetPgSupabase } from "../support/meet-pg-supabase";
import { columnExists, GOV_ADMIN, GOV_AGENT_A, GOV_ORG, GOV_VIEWER, indexExists, seedGov } from "./gov-helpers";

/**
 * Invariants for PR 1 — Order lookup by verified buyer phone (migration 9866).
 *
 * Covers against a real Postgres with `supabase/baseline.sql` applied:
 *  - schema, partial index, HMAC computation, BR 9th-digit parity, no-country rejection, missing key;
 *  - trigger lifecycle: creation, repeat idempotency, empty-update preservation (v1.4.0 compat),
 *    permanent invalidation on conflicting phone, anonymization precedence;
 *  - permissions & RLS: member cannot write orders or execute fn_order_buyer_phone_mark,
 *    member still reads pre-migration orders;
 *  - cross-tenant isolation and concurrency on fn_yampi_gravar_pedido;
 *  - end-to-end crm_list_contact_orders (direct tool + agent bridge paired check).
 */

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => true) }));
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: vi.fn(async () => undefined) }));

const CONN = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`;
const pool = new pg.Pool({ connectionString: CONN, max: 4 });
afterAll(() => pool.end());

const KEY = "arcanex-order-buyer-phone-invariant-key-32bytes";
const ORG_A = randomUUID();
const ORG_B = randomUUID();
const DIA_MS = 24 * 60 * 60 * 1000;

let db: ReturnType<typeof meetPgSupabase>;

async function setKey(value: string | null) {
  if (value === null) {
    await pool.query("delete from private.app_secrets where name = 'nuvemshop_oauth_key'");
  } else {
    await pool.query(
      `insert into private.app_secrets (name, value)
       values ('nuvemshop_oauth_key', $1)
       on conflict (name) do update set value = excluded.value`,
      [value],
    );
  }
}

async function createConversationFixture(params: {
  orgId: string;
  contactPhone: string;
  verifiedSender: string | null;
  inboundAgeMinutes?: number;
}) {
  const contactId = randomUUID();
  const sessionId = randomUUID();
  const conversationId = randomUUID();
  await pool.query(
    "insert into contacts (id, organization_id, name, phone_number) values ($1, $2, 'Comprador Teste', $3)",
    [contactId, params.orgId, params.contactPhone],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
     values ($1, $2, $3, '\\x00'::bytea)`,
    [sessionId, params.orgId, `sess-${sessionId.slice(0, 8)}`],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1, $2, $3, $4, 'open', false)`,
    [conversationId, params.orgId, contactId, sessionId],
  );
  const ts = new Date(Date.now() - (params.inboundAgeMinutes ?? 1) * 60_000).toISOString();
  const metadata = params.verifiedSender ? { remetente_comprovado: params.verifiedSender } : {};
  await pool.query(
    `insert into messages (organization_id, conversation_id, contact_id, channel_session_id, direction, type, body, metadata, sent_at, created_at)
     values ($1, $2, $3, $4, 'inbound', 'text', 'onde esta meu pedido?', $5::jsonb, $6, $6)`,
    [params.orgId, conversationId, contactId, sessionId, JSON.stringify(metadata), ts],
  );
  return { contactId, conversationId };
}

function conversationCtx(orgId: string, contactId: string, conversationId: string): McpContext {
  return {
    organizationId: orgId,
    role: "ai_operator",
    actor: { type: "ai_agent", id: "agent-inv", role: "ai_operator" },
    apiTokenId: "tok-inv",
    requestId: "req-inv",
    turnoDoAgente: true,
    contatoDoTurno: contactId,
    conversaDaIdentidade: conversationId,
    supabase: db.client as never,
  };
}

async function yampiNotice(orgId: string, event: string, eventType: string, body: Record<string, unknown>) {
  const { rows } = await pool.query<{ id: string }>(
    `insert into webhook_events_log (organization_id, provider, raw_body, payload_parsed, event_type, external_id, valid_signature)
     values ($1, 'yampi', $2, $3, $4, $5, true) returning id`,
    [orgId, JSON.stringify(body), JSON.stringify(body), event, `${event}:${randomUUID()}`],
  );
  return {
    id: randomUUID(),
    organization_id: orgId,
    event_type: eventType,
    entity_kind: "yampi_webhook",
    entity_id: rows[0]!.id,
    payload: { webhook_event_id: rows[0]!.id },
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: new Date().toISOString(),
  };
}

beforeAll(async () => {
  seedGov();
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, $2, 'Org A', 'Org A'), ($3, $4, 'Org B', 'Org B')`,
    [ORG_A, `org-a-${ORG_A.slice(0, 8)}`, ORG_B, `org-b-${ORG_B.slice(0, 8)}`],
  );
  db = meetPgSupabase(pool);
  vi.mocked(createAdminClient).mockReturnValue(db.client as never);
  await setKey(KEY);
});

describe("orders.buyer_phone_mark schema, HMAC, trigger, and permissions", () => {
  it("adds column and partial lookup index", () => {
    expect(columnExists("orders", "buyer_phone_mark")).toBe(true);
    expect(indexExists("idx_orders_org_buyer_phone_mark_ordered_at")).toBe(true);
  });

  it("computes org-scoped HMAC, preserves BR 9th-digit parity, rejects codeless phones, and handles missing key", async () => {
    const { rows: r } = await pool.query<{
      m_br9: string;
      m_br8: string;
      m_landline: string;
      m_other_org: string;
      m_no_plus: string | null;
      m_short: string | null;
    }>(
      `select
         public.fn_order_buyer_phone_mark($1, '+55 (11) 98765-4321') as m_br9,
         public.fn_order_buyer_phone_mark($1, '+55 11 8765-4321') as m_br8,
         public.fn_order_buyer_phone_mark($1, '+55 11 3234-5678') as m_landline,
         public.fn_order_buyer_phone_mark($2, '+55 (11) 98765-4321') as m_other_org,
         public.fn_order_buyer_phone_mark($1, '11987654321') as m_no_plus,
         public.fn_order_buyer_phone_mark($1, '+1234') as m_short`,
      [ORG_A, ORG_B],
    );
    expect(r[0]!.m_br9).toMatch(/^[0-9a-f]{64}$/);
    expect(r[0]!.m_br9).toBe(r[0]!.m_br8);
    expect(r[0]!.m_landline).toMatch(/^[0-9a-f]{64}$/);
    expect(r[0]!.m_landline).not.toBe(r[0]!.m_br9);
    expect(r[0]!.m_other_org).not.toBe(r[0]!.m_br9);
    expect(r[0]!.m_no_plus).toBeNull();
    expect(r[0]!.m_short).toBeNull();

    // Missing key returns NULL instead of failing order persistence.
    await setKey(null);
    try {
      const { rows: noKey } = await pool.query<{ m: string | null }>(
        "select public.fn_order_buyer_phone_mark($1, '+5511987654321') as m",
        [ORG_A],
      );
      expect(noKey[0]!.m).toBeNull();

      const res = await processYampiEvent(
        await yampiNotice(ORG_A, "order.created", "yampi.order_created", {
          event: "order.created",
          resource: {
            id: 71001,
            number: "71001",
            value_total: 49.9,
            status: { data: { alias: "paid" } },
            customer: { data: { id: 701, name: "Sem Chave", phone: { full_number: "5511987654321" } } },
          },
        }),
      );
      expect(res).toMatchObject({ status: "ok", detail: "pedido_gravado" });
      const { rows: saved } = await pool.query<{ buyer_phone_mark: string | null }>(
        "select buyer_phone_mark from orders where organization_id = $1 and external_provider = 'yampi' and external_id = '71001'",
        [ORG_A],
      );
      expect(saved[0]?.buyer_phone_mark).toBeNull();
    } finally {
      await setKey(KEY);
    }
  });

  it("trigger preserves on repeat/null/v1.4.0 writes, permanently invalidates on phone change, and clears on anonymization", async () => {
    const { rows: marks } = await pool.query<{ m1: string; m2: string }>(
      `select
         public.fn_order_buyer_phone_mark($1, '+5511987654321') as m1,
         public.fn_order_buyer_phone_mark($1, '+5511911112222') as m2`,
      [ORG_A],
    );
    const { m1, m2 } = marks[0]!;

    // 1. Pre-migration order with NULL mark stays NULL on status-only update, and accepts first valid mark.
    await pool.query(
      `insert into orders (organization_id, external_provider, external_id, status, total_cents, ordered_at)
       values ($1, 'nuvemshop', 'tr-1', 'pending', 1000, now())`,
      [ORG_A],
    );
    await pool.query(
      "update orders set status = 'paid' where organization_id = $1 and external_id = 'tr-1'",
      [ORG_A],
    );
    expect(
      (await pool.query("select buyer_phone_mark from orders where organization_id = $1 and external_id = 'tr-1'", [ORG_A]))
        .rows[0].buyer_phone_mark,
    ).toBeNull();

    // Receives first valid mark.
    await pool.query(
      "update orders set buyer_phone_mark = $2 where organization_id = $1 and external_id = 'tr-1'",
      [ORG_A, m1],
    );
    // Repeat with same mark -> unchanged.
    await pool.query(
      "update orders set buyer_phone_mark = $2, status = 'shipped' where organization_id = $1 and external_id = 'tr-1'",
      [ORG_A, m1],
    );
    // Empty/null update or v1.4.0-style write omitting buyer_phone_mark -> preserves m1.
    await pool.query(
      "update orders set buyer_phone_mark = null where organization_id = $1 and external_id = 'tr-1'",
      [ORG_A],
    );
    await pool.query(
      "update orders set status = 'delivered' where organization_id = $1 and external_id = 'tr-1'",
      [ORG_A],
    );
    expect(
      (await pool.query("select buyer_phone_mark from orders where organization_id = $1 and external_id = 'tr-1'", [ORG_A]))
        .rows[0].buyer_phone_mark,
    ).toBe(m1);

    // 2. Conflicting phone permanently invalidates, and later writes (old phone, new phone, null) never restore it.
    await pool.query(
      "update orders set buyer_phone_mark = $2 where organization_id = $1 and external_id = 'tr-1'",
      [ORG_A, m2],
    );
    expect(
      (await pool.query("select buyer_phone_mark from orders where organization_id = $1 and external_id = 'tr-1'", [ORG_A]))
        .rows[0].buyer_phone_mark,
    ).toBe("invalidated");

    for (const next of [m1, m2, null]) {
      await pool.query(
        "update orders set buyer_phone_mark = $2 where organization_id = $1 and external_id = 'tr-1'",
        [ORG_A, next],
      );
      expect(
        (await pool.query("select buyer_phone_mark from orders where organization_id = $1 and external_id = 'tr-1'", [ORG_A]))
          .rows[0].buyer_phone_mark,
      ).toBe("invalidated");
    }

    // 3. Anonymization prevails and subsequent updates cannot re-attach a mark.
    await pool.query(
      "update orders set is_anonymized = true where organization_id = $1 and external_id = 'tr-1'",
      [ORG_A],
    );
    expect(
      (await pool.query("select buyer_phone_mark, is_anonymized from orders where organization_id = $1 and external_id = 'tr-1'", [ORG_A]))
        .rows[0],
    ).toEqual({ buyer_phone_mark: null, is_anonymized: true });

    await pool.query(
      "update orders set buyer_phone_mark = $2 where organization_id = $1 and external_id = 'tr-1'",
      [ORG_A, m1],
    );
    expect(
      (await pool.query("select buyer_phone_mark, is_anonymized from orders where organization_id = $1 and external_id = 'tr-1'", [ORG_A]))
        .rows[0],
    ).toEqual({ buyer_phone_mark: null, is_anonymized: true });
  });

  it("blocks org members and anon from calling fn_order_buyer_phone_mark or writing orders, while keeping member reads of legacy orders", async () => {
    const { rows: privs } = await pool.query<{ anon: boolean; auth: boolean; svc: boolean }>(
      `select
         has_function_privilege('anon', 'public.fn_order_buyer_phone_mark(uuid, text)', 'EXECUTE') as anon,
         has_function_privilege('authenticated', 'public.fn_order_buyer_phone_mark(uuid, text)', 'EXECUTE') as auth,
         has_function_privilege('service_role', 'public.fn_order_buyer_phone_mark(uuid, text)', 'EXECUTE') as svc`,
    );
    expect(privs[0]).toEqual({ anon: false, auth: false, svc: true });

    // Seed a legacy order without buyer_phone_mark in GOV_ORG.
    const legacyId = randomUUID();
    await pool.query(
      `insert into orders (id, organization_id, external_provider, external_id, status, total_cents, ordered_at)
       values ($1, $2, 'yampi', 'legacy-1', 'paid', 9900, now() - interval '300 days')`,
      [legacyId, GOV_ORG],
    );

    const client = new pg.Client({ connectionString: CONN });
    await client.connect();
    try {
      for (const userId of [GOV_VIEWER, GOV_AGENT_A, GOV_ADMIN]) {
        await client.query("begin");
        await client.query("set local role authenticated");
        await client.query("select set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ sub: userId }),
        ]);

        // Cannot execute fn_order_buyer_phone_mark.
        await client.query("savepoint sp_rpc");
        await expect(
          client.query("select public.fn_order_buyer_phone_mark($1, '+5511987654321')", [GOV_ORG]),
        ).rejects.toThrow(/permission denied/i);
        await client.query("rollback to savepoint sp_rpc");

        // Cannot update orders.buyer_phone_mark (0 rows or RLS/permission error).
        await client.query("savepoint sp_upd");
        let updated = 0;
        try {
          const r = await client.query(
            "update orders set buyer_phone_mark = 'forged' where id = $1 returning id",
            [legacyId],
          );
          updated = r.rowCount ?? 0;
        } catch (err) {
          expect(String(err)).toMatch(/row-level security|permission denied/i);
        } finally {
          await client.query("rollback to savepoint sp_upd");
        }
        expect(updated).toBe(0);

        // Can still read legacy order without buyer_phone_mark.
        const read = await client.query("select id from orders where id = $1", [legacyId]);
        expect(read.rows).toHaveLength(1);

        await client.query("rollback");
      }
    } finally {
      await client.end();
    }
  });

  it("handles two concurrent Yampi order notices consistently (same phone stays valid; different phone invalidates)", async () => {
    const runPair = async (extId: string, phone1: string, phone2: string) => {
      const c1 = new pg.Client({ connectionString: CONN });
      const c2 = new pg.Client({ connectionString: CONN });
      await Promise.all([c1.connect(), c2.connect()]);
      try {
        const call = (c: pg.Client, tel: string) =>
          c.query(
            `select public.fn_yampi_gravar_pedido($1, $2, now(), $3, null, null,
               '{"status":"paid","total_cents":5000,"currency":"BRL","ordered_at":"2026-12-30T10:00:00Z"}',
               '{"customer_external_id":"conc-1"}')`,
            [ORG_A, extId, tel],
          );
        await Promise.all([call(c1, phone1), call(c2, phone2)]);
      } finally {
        await Promise.all([c1.end(), c2.end()]);
      }
      const { rows } = await pool.query<{ buyer_phone_mark: string | null }>(
        "select buyer_phone_mark from orders where organization_id = $1 and external_provider = 'yampi' and external_id = $2",
        [ORG_A, extId],
      );
      expect(rows).toHaveLength(1);
      return rows[0]!.buyer_phone_mark;
    };

    const { rows: expected } = await pool.query<{ m: string }>(
      "select public.fn_order_buyer_phone_mark($1, '+5511987654321') as m",
      [ORG_A],
    );
    expect(await runPair("conc-same", "+5511987654321", "+551187654321")).toBe(expected[0]!.m);
    expect(await runPair("conc-diff", "+5511987654321", "+5511911112222")).toBe("invalidated");
  });
});

describe("crm_list_contact_orders end-to-end against Postgres + paired agent-bridge check", () => {
  it("matches verified buyer by BR 9th-digit parity, hides other-phone/Shopify/old/cross-org orders, and proves direct vs agent-bridge parity", async () => {
    const buyer = await createConversationFixture({
      orgId: ORG_A,
      contactPhone: "+5511970001111",
      // Customer writes without 9th digit; Yampi order has "(11) 97000-1111".
      verifiedSender: "+551170001111",
    });

    const recentDate = new Date(Date.now() - 10 * DIA_MS).toISOString();
    const day179 = new Date(Date.now() - 179 * DIA_MS).toISOString();
    const day181 = new Date(Date.now() - 181 * DIA_MS).toISOString();

    // Order via real Yampi worker with Brazilian national phone "(11) 97000-1111".
    const yampiRes = await processYampiEvent(
      await yampiNotice(ORG_A, "order.created", "yampi.order_created", {
        event: "order.created",
        resource: {
          id: 72001,
          number: "72001",
          value_total: 129.9,
          created_at: recentDate,
          status: { data: { alias: "shipped" } },
          track_code: "BR72001SP",
          customer: {
            data: {
              id: 7201,
              name: "Nome Secreto Comprador",
              email: "comprador72001@exemplo.com",
              phone: { formated_number: "(11) 97000-1111" },
            },
          },
        },
      }),
    );
    expect(yampiRes).toMatchObject({ status: "ok" });

    // Additional orders in DB: 179d (allowed), 181d (excluded), Shopify (excluded),
    // same contact with DIFFERENT phone (excluded), Org B with SAME phone (isolated).
    const { rows: m } = await pool.query<{ mA: string; mOther: string; mB: string }>(
      `select
         public.fn_order_buyer_phone_mark($1, '+5511970001111') as "mA",
         public.fn_order_buyer_phone_mark($1, '+5511922223333') as "mOther",
         public.fn_order_buyer_phone_mark($2, '+5511970001111') as "mB"`,
      [ORG_A, ORG_B],
    );

    await pool.query(
      `insert into orders (organization_id, external_provider, external_id, customer_external_id, contact_id, buyer_phone_mark, status, total_cents, currency, ordered_at)
       values
         ($1, 'yampi', '72179', '7201', $3, $4, 'paid', 1000, 'BRL', $7),
         ($1, 'yampi', '72181', '7201', $3, $4, 'paid', 1000, 'BRL', $8),
         ($1, 'shopify', '72shop', '7201', $3, $4, 'paid', 1000, 'BRL', $9),
         ($1, 'yampi', '72other', '9999', $3, $5, 'paid', 1000, 'BRL', $9),
         ($2, 'yampi', '72orgb', '7201', null, $6, 'paid', 1000, 'BRL', $9)`,
      [ORG_A, ORG_B, buyer.contactId, m[0]!.mA, m[0]!.mOther, m[0]!.mB, day179, day181, recentDate],
    );

    const ctx = conversationCtx(ORG_A, buyer.contactId, buyer.conversationId);

    // 1. Direct tool call.
    const direct = (await crmListContactOrders.handler(
      { contact_id: buyer.contactId, limite: 10 },
      ctx,
    )) as { pedidos: Array<Record<string, unknown>> };

    expect(direct.pedidos.map((p) => p.external_id).sort()).toEqual(["72001", "72179"]);
    const raw = JSON.stringify(direct);
    expect(raw).toContain("BR72001SP");
    expect(raw).not.toContain("Nome Secreto Comprador");
    expect(raw).not.toContain("72181");
    expect(raw).not.toContain("72shop");
    expect(raw).not.toContain("72other");
    expect(raw).not.toContain("72orgb");

    // 2. Agent-bridge call (paired with direct call on the exact same data).
    vi.mocked(auditMcpToolCall).mockClear();
    const ator = { type: "ai_agent", id: "agent-inv", role: "ai_operator" };
    const tools = pickToolsFromMcp({
      toolIds: ["crm_list_contact_orders"],
      auth: { organizationId: ORG_A, role: "ai_operator", scopes: ["mcp:read"], actor: ator, apiTokenId: "tok-inv" },
      ctx,
      supabase: db.client as never,
      pipelineIds: [],
      handoffToolEnabled: false,
      handoffSignal: { triggered: false },
      contatoDoTurno: buyer.contactId,
    } as never);
    const viaAgentBridge = await tools.crm_list_contact_orders!.execute!(
      { contact_id: buyer.contactId, limite: 10 },
      { toolCallId: "pair-ok", messages: [] } as never,
    );
    expect(viaAgentBridge).toEqual(direct);
    expect(vi.mocked(auditMcpToolCall).mock.calls[0]?.[0]).toMatchObject({
      toolName: "crm_list_contact_orders",
      success: true,
    });

    // 3. Unverified conversation: direct tool and agent-bridge both refuse identically and record observable reason.
    const unverified = await createConversationFixture({
      orgId: ORG_A,
      contactPhone: "+5511970009999",
      verifiedSender: null,
    });
    const { rows: mUnv } = await pool.query<{ m: string }>(
      "select public.fn_order_buyer_phone_mark($1, '+5511970009999') as m",
      [ORG_A],
    );
    await pool.query(
      `insert into orders (organization_id, external_provider, external_id, customer_external_id, contact_id, buyer_phone_mark, status, total_cents, currency, ordered_at)
       values ($1, 'yampi', '72unv', '7299', $2, $3, 'paid', 1000, 'BRL', $4)`,
      [ORG_A, unverified.contactId, mUnv[0]!.m, recentDate],
    );
    const unvCtx = conversationCtx(ORG_A, unverified.contactId, unverified.conversationId);
    const directUnv = (await crmListContactOrders.handler(
      { contact_id: unverified.contactId, limite: 10 },
      unvCtx,
    )) as { pedidos: unknown[]; mensagem: string };
    expect(directUnv.pedidos).toEqual([]);
    expect(directUnv.mensagem).toContain(OFERECA_A_EQUIPE);
    expect(motivoDoVazioDosPedidos(directUnv)).toBe("cliente_sem_identidade_comprovada");

    vi.mocked(auditMcpToolCall).mockClear();
    const toolsUnv = pickToolsFromMcp({
      toolIds: ["crm_list_contact_orders"],
      auth: { organizationId: ORG_A, role: "ai_operator", scopes: ["mcp:read"], actor: ator, apiTokenId: "tok-inv" },
      ctx: unvCtx,
      supabase: db.client as never,
      pipelineIds: [],
      handoffToolEnabled: false,
      handoffSignal: { triggered: false },
      contatoDoTurno: unverified.contactId,
    } as never);
    const bridgeUnv = await toolsUnv.crm_list_contact_orders!.execute!(
      { contact_id: unverified.contactId, limite: 10 },
      { toolCallId: "pair-unv", messages: [] } as never,
    );
    expect(bridgeUnv).toEqual(directUnv);
    expect(vi.mocked(auditMcpToolCall).mock.calls[0]?.[0]).toMatchObject({
      toolName: "crm_list_contact_orders",
      success: false,
      desfecho: "sem_resultado",
      motivo: "cliente_sem_identidade_comprovada",
    });

    // 4. Org B buyer with the SAME phone sees only Org B's order, never Org A's.
    const buyerB = await createConversationFixture({
      orgId: ORG_B,
      contactPhone: "+5511970001111",
      verifiedSender: "+5511970001111",
    });
    const resB = (await crmListContactOrders.handler(
      { contact_id: buyerB.contactId, limite: 10 },
      conversationCtx(ORG_B, buyerB.contactId, buyerB.conversationId),
    )) as { pedidos: Array<Record<string, unknown>> };
    expect(resB.pedidos.map((p) => p.external_id)).toEqual(["72orgb"]);

    // 5. Ambiguous phone in same store (two distinct customer_external_id) blocks automatic lookup.
    const ambig = await createConversationFixture({
      orgId: ORG_A,
      contactPhone: "+5511960002222",
      verifiedSender: "+5511960002222",
    });
    const { rows: mAmbig } = await pool.query<{ m: string }>(
      "select public.fn_order_buyer_phone_mark($1, '+5511960002222') as m",
      [ORG_A],
    );
    await pool.query(
      `insert into orders (organization_id, external_provider, external_id, customer_external_id, buyer_phone_mark, status, total_cents, currency, ordered_at)
       values
         ($1, 'nuvemshop', 'amb-1', 'cust-A', $2, 'paid', 1000, 'BRL', $3),
         ($1, 'nuvemshop', 'amb-2', 'cust-B', $2, 'paid', 2000, 'BRL', $3)`,
      [ORG_A, mAmbig[0]!.m, recentDate],
    );
    const resAmbig = (await crmListContactOrders.handler(
      { contact_id: ambig.contactId, limite: 10 },
      conversationCtx(ORG_A, ambig.contactId, ambig.conversationId),
    )) as { pedidos: unknown[]; mensagem: string };
    expect(resAmbig.pedidos).toEqual([]);
    expect(resAmbig.mensagem).toContain(OFERECA_A_EQUIPE);
    expect(motivoDoVazioDosPedidos(resAmbig)).toBe("telefone_ambiguo_na_loja");

    // 6. Outside a conversation (HTTP MCP / staff), legacy and Shopify orders keep existing contract.
    const staffRes = (await crmListContactOrders.handler(
      { contact_id: buyer.contactId, limite: 10 },
      {
        organizationId: ORG_A,
        role: "agent",
        actor: { type: "api_token", id: "tok-staff" },
        apiTokenId: "tok-staff",
        requestId: "req-staff",
        supabase: db.client as never,
      } as McpContext,
    )) as { pedidos: Array<Record<string, unknown>> };
    expect(staffRes.pedidos.map((p) => p.external_id)).toEqual(
      expect.arrayContaining(["72001", "72179", "72181", "72shop", "72other"]),
    );
  });

  it("Nuvemshop and Loja Integrada workers persist buyer_phone_mark in real Postgres following store rules", async () => {
    // 1. Loja Integrada: BR national phone produces canonical mark in real Postgres.
    const liRes = await processLojaIntegradaOrderCreated({
      id: randomUUID(),
      organization_id: ORG_A,
      event_type: "loja_integrada.order_created",
      entity_kind: "loja_integrada_webhook",
      entity_id: null,
      payload: {
        id: 81001,
        numero: "81001",
        valor_total: 89.9,
        moeda: "BRL",
        cliente: { id: 8101, nome: "Comprador LI", telefone_celular: "(11) 98111-2222" },
        situacao: { codigo: "pago", nome: "Pago", aprovado: true, cancelado: false },
        data_criacao: new Date().toISOString(),
      },
      metadata: {},
      consumed_by: [],
      attempts: 0,
      created_at: new Date().toISOString(),
    });
    expect(liRes).toMatchObject({ status: "ok" });

    const { rows: expectedLi } = await pool.query<{ m: string }>(
      "select public.fn_order_buyer_phone_mark($1, '+551181112222') as m",
      [ORG_A],
    );
    const { rows: liRow } = await pool.query<{ buyer_phone_mark: string | null }>(
      "select buyer_phone_mark from orders where organization_id = $1 and external_provider = 'external' and external_id = 'loja_integrada:81001'",
      [ORG_A],
    );
    expect(liRow[0]?.buyer_phone_mark).toBe(expectedLi[0]!.m);

    // 2. Nuvemshop: profile phone alone creates NO mark; order contact_phone creates mark.
    const { rows: enc } = await pool.query<{ tok: Buffer }>(
      "select public.fn_encrypt_oauth('nuvemshop-token-inv') as tok",
    );
    await pool.query(
      `insert into tenant_integrations (organization_id, provider, status, store_metadata, oauth_access_token_encrypted, webhook_secret_encrypted)
       values ($1, 'nuvemshop', 'healthy', '{"store_id":"777"}'::jsonb, $2, '\\x00'::bytea)
       on conflict (organization_id, provider) do update
         set status = 'healthy', store_metadata = excluded.store_metadata, oauth_access_token_encrypted = excluded.oauth_access_token_encrypted`,
      [ORG_A, enc[0]!.tok],
    );

    const originalFetch = globalThis.fetch;
    try {
      // Profile phone ONLY (no contact_phone) -> buyer_phone_mark stays NULL.
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            id: 82001,
            status: "open",
            payment_status: "paid",
            total: "120.00",
            currency: "BRL",
            customer: { id: 8201, phone: "+55 11 98222-3333" },
            contact_phone: null,
            created_at: new Date().toISOString(),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ) as typeof fetch;

      const nsProfileOnly = await processNuvemshopOrderCreated({
        id: randomUUID(),
        organization_id: ORG_A,
        event_type: "nuvemshop.order_created",
        entity_kind: "nuvemshop_webhook",
        entity_id: null,
        payload: { store_id: 777, event: "order/created", id: 82001 },
        metadata: {},
        consumed_by: [],
        attempts: 0,
        created_at: new Date().toISOString(),
      });
      expect(nsProfileOnly).toMatchObject({ status: "ok" });
      const { rows: nsRow1 } = await pool.query<{ buyer_phone_mark: string | null }>(
        "select buyer_phone_mark from orders where organization_id = $1 and external_provider = 'nuvemshop' and external_id = '82001'",
        [ORG_A],
      );
      expect(nsRow1[0]?.buyer_phone_mark).toBeNull();

      // Order contact_phone with reliable address country -> valid mark.
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            id: 82002,
            status: "open",
            payment_status: "paid",
            total: "120.00",
            currency: "BRL",
            customer: { id: 8202, phone: null },
            contact_phone: "(11) 98222-3333",
            shipping_address: { country: "BR" },
            created_at: new Date().toISOString(),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ) as typeof fetch;

      const nsOrderPhone = await processNuvemshopOrderCreated({
        id: randomUUID(),
        organization_id: ORG_A,
        event_type: "nuvemshop.order_created",
        entity_kind: "nuvemshop_webhook",
        entity_id: null,
        payload: { store_id: 777, event: "order/created", id: 82002 },
        metadata: {},
        consumed_by: [],
        attempts: 0,
        created_at: new Date().toISOString(),
      });
      expect(nsOrderPhone).toMatchObject({ status: "ok" });
      const { rows: expectedNs } = await pool.query<{ m: string }>(
        "select public.fn_order_buyer_phone_mark($1, '+551182223333') as m",
        [ORG_A],
      );
      const { rows: nsRow2 } = await pool.query<{ buyer_phone_mark: string | null }>(
        "select buyer_phone_mark from orders where organization_id = $1 and external_provider = 'nuvemshop' and external_id = '82002'",
        [ORG_A],
      );
      expect(nsRow2[0]?.buyer_phone_mark).toBe(expectedNs[0]!.m);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
