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
import {
  columnExists,
  GOV_ADMIN,
  GOV_AGENT_A,
  GOV_ORG,
  GOV_VIEWER,
  indexExists,
  seedGov,
  sql,
} from "./gov-helpers";
import { tratarFila } from "./lgpd-fila";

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

async function yampiNotice(
  orgId: string,
  event: string,
  eventType: string,
  body: Record<string, unknown>,
) {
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
            customer: {
              data: { id: 701, name: "Sem Chave", phone: { full_number: "5511987654321" } },
            },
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
      (
        await pool.query(
          "select buyer_phone_mark from orders where organization_id = $1 and external_id = 'tr-1'",
          [ORG_A],
        )
      ).rows[0].buyer_phone_mark,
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
      (
        await pool.query(
          "select buyer_phone_mark from orders where organization_id = $1 and external_id = 'tr-1'",
          [ORG_A],
        )
      ).rows[0].buyer_phone_mark,
    ).toBe(m1);

    // 2. Conflicting phone permanently invalidates, and later writes (old phone, new phone, null) never restore it.
    await pool.query(
      "update orders set buyer_phone_mark = $2 where organization_id = $1 and external_id = 'tr-1'",
      [ORG_A, m2],
    );
    expect(
      (
        await pool.query(
          "select buyer_phone_mark from orders where organization_id = $1 and external_id = 'tr-1'",
          [ORG_A],
        )
      ).rows[0].buyer_phone_mark,
    ).toBe("invalidated");

    for (const next of [m1, m2, null]) {
      await pool.query(
        "update orders set buyer_phone_mark = $2 where organization_id = $1 and external_id = 'tr-1'",
        [ORG_A, next],
      );
      expect(
        (
          await pool.query(
            "select buyer_phone_mark from orders where organization_id = $1 and external_id = 'tr-1'",
            [ORG_A],
          )
        ).rows[0].buyer_phone_mark,
      ).toBe("invalidated");
    }

    // 3. Anonymization prevails and subsequent updates cannot re-attach a mark.
    await pool.query(
      "update orders set is_anonymized = true where organization_id = $1 and external_id = 'tr-1'",
      [ORG_A],
    );
    expect(
      (
        await pool.query(
          "select buyer_phone_mark, is_anonymized from orders where organization_id = $1 and external_id = 'tr-1'",
          [ORG_A],
        )
      ).rows[0],
    ).toEqual({ buyer_phone_mark: null, is_anonymized: true });

    await pool.query(
      "update orders set buyer_phone_mark = $2 where organization_id = $1 and external_id = 'tr-1'",
      [ORG_A, m1],
    );
    expect(
      (
        await pool.query(
          "select buyer_phone_mark, is_anonymized from orders where organization_id = $1 and external_id = 'tr-1'",
          [ORG_A],
        )
      ).rows[0],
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

    // Order via real Yampi worker with distinct internal id (5001) vs commercial number (1005001)
    // and Brazilian national phone "(11) 97000-1111".
    const yampiRes = await processYampiEvent(
      await yampiNotice(ORG_A, "order.created", "yampi.order_created", {
        event: "order.created",
        resource: {
          id: 5001,
          number: "1005001",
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

    // Additional orders in DB: 179d without commercial number (allowed, omits order_number),
    // 181d (excluded), Shopify (excluded), same contact with DIFFERENT phone (excluded),
    // Org B with SAME phone (isolated).
    const { rows: m } = await pool.query<{ mA: string; mOther: string; mB: string }>(
      `select
         public.fn_order_buyer_phone_mark($1, '+5511970001111') as "mA",
         public.fn_order_buyer_phone_mark($1, '+5511922223333') as "mOther",
         public.fn_order_buyer_phone_mark($2, '+5511970001111') as "mB"`,
      [ORG_A, ORG_B],
    );

    await pool.query(
      `insert into orders (organization_id, external_provider, external_id, customer_external_id, contact_id, buyer_phone_mark, status, total_cents, currency, ordered_at, payload)
       values
         ($1, 'yampi', '72179', '7201', $3, $4, 'paid', 1000, 'BRL', $7, '{"platform":"yampi"}'::jsonb),
         ($1, 'yampi', '72181', '7201', $3, $4, 'paid', 1000, 'BRL', $8, '{"platform":"yampi","number":"1072181"}'::jsonb),
         ($1, 'shopify', '72shop', '7201', $3, $4, 'paid', 1000, 'BRL', $9, '{"number":"1072shop"}'::jsonb),
         ($1, 'yampi', '72other', '9999', $3, $5, 'paid', 1000, 'BRL', $9, '{"platform":"yampi","number":"1072other"}'::jsonb),
         ($2, 'yampi', '72orgb', '7201', null, $6, 'paid', 1000, 'BRL', $9, '{"platform":"yampi","number":"1072orgb"}'::jsonb)`,
      [ORG_A, ORG_B, buyer.contactId, m[0]!.mA, m[0]!.mOther, m[0]!.mB, day179, day181, recentDate],
    );

    const ctx = conversationCtx(ORG_A, buyer.contactId, buyer.conversationId);

    // 1. Direct tool call: receives commercial number 1005001 (never technical id 5001),
    // omits order_number when absent (72179), and excludes old/Shopify/other-phone/cross-org orders.
    const direct = (await crmListContactOrders.handler(
      { contact_id: buyer.contactId, limite: 10 },
      ctx,
    )) as { pedidos: Array<Record<string, unknown>> };

    expect(direct.pedidos).toHaveLength(2);
    expect(direct.pedidos[0]).toMatchObject({
      order_number: "1005001",
      external_provider: "yampi",
      status: "shipped",
      total_cents: 12990,
      tracking_code: "BR72001SP",
    });
    expect(direct.pedidos[0]).not.toHaveProperty("external_id");
    expect(direct.pedidos[0]).not.toHaveProperty("id");
    expect(direct.pedidos[1]).not.toHaveProperty("order_number");
    expect(direct.pedidos[1]).not.toHaveProperty("external_id");
    expect(direct.pedidos[1]).toMatchObject({
      external_provider: "yampi",
      total_cents: 1000,
      status: "paid",
    });
    const raw = JSON.stringify(direct);
    expect(raw).toContain("1005001");
    expect(raw).toContain("BR72001SP");
    expect(raw).not.toContain('"5001"');
    expect(raw).not.toContain("72179");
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
      auth: {
        organizationId: ORG_A,
        role: "ai_operator",
        scopes: ["mcp:read"],
        actor: ator,
        apiTokenId: "tok-inv",
      },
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

    // 2b. Legitimate empty lookup: uniform message, motivoDoVazio is null, and agent bridge audits success: true.
    const emptyBuyer = await createConversationFixture({
      orgId: ORG_A,
      contactPhone: "+5511970008888",
      verifiedSender: "+5511970008888",
    });
    const emptyCtx = conversationCtx(ORG_A, emptyBuyer.contactId, emptyBuyer.conversationId);
    const directEmpty = (await crmListContactOrders.handler(
      { contact_id: emptyBuyer.contactId, limite: 10 },
      emptyCtx,
    )) as { pedidos: unknown[]; mensagem: string };
    expect(directEmpty.pedidos).toEqual([]);
    expect(directEmpty.mensagem).toContain(OFERECA_A_EQUIPE);
    expect(motivoDoVazioDosPedidos(directEmpty)).toBeNull();

    vi.mocked(auditMcpToolCall).mockClear();
    const toolsEmpty = pickToolsFromMcp({
      toolIds: ["crm_list_contact_orders"],
      auth: {
        organizationId: ORG_A,
        role: "ai_operator",
        scopes: ["mcp:read"],
        actor: ator,
        apiTokenId: "tok-inv",
      },
      ctx: emptyCtx,
      supabase: db.client as never,
      pipelineIds: [],
      handoffToolEnabled: false,
      handoffSignal: { triggered: false },
      contatoDoTurno: emptyBuyer.contactId,
    } as never);
    const bridgeEmpty = await toolsEmpty.crm_list_contact_orders!.execute!(
      { contact_id: emptyBuyer.contactId, limite: 10 },
      { toolCallId: "pair-empty", messages: [] } as never,
    );
    expect(bridgeEmpty).toEqual(directEmpty);
    const emptyAudit = vi.mocked(auditMcpToolCall).mock.calls[0]?.[0];
    expect(emptyAudit).toMatchObject({ toolName: "crm_list_contact_orders", success: true });
    expect(emptyAudit).not.toHaveProperty("desfecho");
    expect(emptyAudit).not.toHaveProperty("motivo");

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
    expect(directUnv).toEqual(directEmpty);
    expect(motivoDoVazioDosPedidos(directUnv)).toBe("cliente_sem_identidade_comprovada");

    vi.mocked(auditMcpToolCall).mockClear();
    const toolsUnv = pickToolsFromMcp({
      toolIds: ["crm_list_contact_orders"],
      auth: {
        organizationId: ORG_A,
        role: "ai_operator",
        scopes: ["mcp:read"],
        actor: ator,
        apiTokenId: "tok-inv",
      },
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
    expect(resB.pedidos.map((p) => p.order_number)).toEqual(["1072orgb"]);

    // 5. Ambiguous phone in same store (two distinct customer_external_id) blocks automatic lookup
    // and audits failure reason via agent bridge while keeping customer message uniform.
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
    const ambigCtx = conversationCtx(ORG_A, ambig.contactId, ambig.conversationId);
    const resAmbig = (await crmListContactOrders.handler(
      { contact_id: ambig.contactId, limite: 10 },
      ambigCtx,
    )) as { pedidos: unknown[]; mensagem: string };
    expect(resAmbig).toEqual(directEmpty);
    expect(motivoDoVazioDosPedidos(resAmbig)).toBe("telefone_ambiguo_na_loja");

    vi.mocked(auditMcpToolCall).mockClear();
    const toolsAmbig = pickToolsFromMcp({
      toolIds: ["crm_list_contact_orders"],
      auth: {
        organizationId: ORG_A,
        role: "ai_operator",
        scopes: ["mcp:read"],
        actor: ator,
        apiTokenId: "tok-inv",
      },
      ctx: ambigCtx,
      supabase: db.client as never,
      pipelineIds: [],
      handoffToolEnabled: false,
      handoffSignal: { triggered: false },
      contatoDoTurno: ambig.contactId,
    } as never);
    await toolsAmbig.crm_list_contact_orders!.execute!(
      { contact_id: ambig.contactId, limite: 10 },
      { toolCallId: "pair-ambig", messages: [] } as never,
    );
    expect(vi.mocked(auditMcpToolCall).mock.calls[0]?.[0]).toMatchObject({
      toolName: "crm_list_contact_orders",
      success: false,
      desfecho: "sem_resultado",
      motivo: "telefone_ambiguo_na_loja",
    });

    // 5b. Missing encryption key during lookup: same customer message, observable motivo via bridge.
    await setKey(null);
    try {
      vi.mocked(auditMcpToolCall).mockClear();
      const bridgeNoKey = await tools.crm_list_contact_orders!.execute!(
        { contact_id: buyer.contactId, limite: 10 },
        { toolCallId: "pair-nokey", messages: [] } as never,
      );
      expect(bridgeNoKey).toEqual(directEmpty);
      expect(vi.mocked(auditMcpToolCall).mock.calls[0]?.[0]).toMatchObject({
        toolName: "crm_list_contact_orders",
        success: false,
        desfecho: "sem_resultado",
        motivo: "chave_de_cifra_ausente",
      });
    } finally {
      await setKey(KEY);
    }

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
      expect.arrayContaining(["5001", "72179", "72181", "72shop", "72other"]),
    );
  });

  it("Nuvemshop and Loja Integrada run end-to-end from synthetic notice through real worker and Postgres to conversation lookup", async () => {
    // 1. Loja Integrada: distinct internal id (5003) vs commercial numero (1005003), plus an order without numero (5004).
    const liWithNum = await processLojaIntegradaOrderCreated({
      id: randomUUID(),
      organization_id: ORG_A,
      event_type: "loja_integrada.order_created",
      entity_kind: "loja_integrada_webhook",
      entity_id: null,
      payload: {
        id: 5003,
        numero: "1005003",
        valor_total: 89.9,
        moeda: "BRL",
        cliente: { id: 8101, nome: "Comprador LI", telefone_celular: "(11) 98111-2222" },
        situacao: { codigo: "pago", nome: "Pago", aprovado: true, cancelado: false },
        data_criacao: new Date(Date.now() - 2 * 60_000).toISOString(),
      },
      metadata: {},
      consumed_by: [],
      attempts: 0,
      created_at: new Date().toISOString(),
    });
    expect(liWithNum).toMatchObject({ status: "ok" });

    const liNoNum = await processLojaIntegradaOrderCreated({
      id: randomUUID(),
      organization_id: ORG_A,
      event_type: "loja_integrada.order_created",
      entity_kind: "loja_integrada_webhook",
      entity_id: null,
      payload: {
        id: 5004,
        valor_total: 42.5,
        moeda: "BRL",
        cliente: { id: 8101, nome: "Comprador LI", telefone_celular: "(11) 98111-2222" },
        situacao: { codigo: "pago", nome: "Pago", aprovado: true, cancelado: false },
        data_criacao: new Date(Date.now() - 60_000).toISOString(),
      },
      metadata: {},
      consumed_by: [],
      attempts: 0,
      created_at: new Date().toISOString(),
    });
    expect(liNoNum).toMatchObject({ status: "ok" });

    const { rows: expectedLi } = await pool.query<{ m: string }>(
      "select public.fn_order_buyer_phone_mark($1, '+551181112222') as m",
      [ORG_A],
    );
    const { rows: liRow } = await pool.query<{ buyer_phone_mark: string | null }>(
      "select buyer_phone_mark from orders where organization_id = $1 and external_provider = 'external' and external_id = 'loja_integrada:5003'",
      [ORG_A],
    );
    expect(liRow[0]?.buyer_phone_mark).toBe(expectedLi[0]!.m);

    // Conversation query for Loja Integrada buyer: returns worker-persisted orders, commercial number 1005003,
    // omits order_number when numero was absent (never derives it from loja_integrada:5004), and never leaks prefix/external_id.
    const liBuyer = await createConversationFixture({
      orgId: ORG_A,
      contactPhone: "+5511981112222",
      verifiedSender: "+551181112222",
    });
    const liLookup = (await crmListContactOrders.handler(
      { contact_id: liBuyer.contactId, limite: 10 },
      conversationCtx(ORG_A, liBuyer.contactId, liBuyer.conversationId),
    )) as { pedidos: Array<Record<string, unknown>> };
    expect(liLookup.pedidos).toHaveLength(2);
    const liWithNumRes = liLookup.pedidos.find((p) => p.total_cents === 8990);
    const liNoNumRes = liLookup.pedidos.find((p) => p.total_cents === 4250);
    expect(liWithNumRes).toMatchObject({
      order_number: "1005003",
      external_provider: "external",
      status: "paid",
    });
    expect(liNoNumRes).toBeDefined();
    expect(liNoNumRes).not.toHaveProperty("order_number");
    for (const p of liLookup.pedidos) {
      expect(p).not.toHaveProperty("external_id");
      expect(p).not.toHaveProperty("id");
    }
    expect(JSON.stringify(liLookup)).not.toContain("loja_integrada:5003");
    expect(JSON.stringify(liLookup)).not.toContain("loja_integrada:5004");
    expect(JSON.stringify(liLookup)).not.toContain("Comprador LI");

    // 2. Nuvemshop: profile phone alone creates NO mark; order contact_phone creates mark and returns commercial number 1005002.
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
      globalThis.fetch = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              id: 5005,
              number: 1005005,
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
        payload: { store_id: 777, event: "order/created", id: 5005 },
        metadata: {},
        consumed_by: [],
        attempts: 0,
        created_at: new Date().toISOString(),
      });
      expect(nsProfileOnly).toMatchObject({ status: "ok" });
      const { rows: nsRow1 } = await pool.query<{ buyer_phone_mark: string | null }>(
        "select buyer_phone_mark from orders where organization_id = $1 and external_provider = 'nuvemshop' and external_id = '5005'",
        [ORG_A],
      );
      expect(nsRow1[0]?.buyer_phone_mark).toBeNull();

      // Order contact_phone with reliable address country -> valid mark and distinct internal id (5002) vs commercial number (1005002).
      globalThis.fetch = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              id: 5002,
              number: 1005002,
              status: "open",
              payment_status: "paid",
              total: "120.00",
              currency: "BRL",
              customer: { id: 8202, name: "Nome Nuvemshop Secreto", phone: null },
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
        payload: { store_id: 777, event: "order/created", id: 5002 },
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
        "select buyer_phone_mark from orders where organization_id = $1 and external_provider = 'nuvemshop' and external_id = '5002'",
        [ORG_A],
      );
      expect(nsRow2[0]?.buyer_phone_mark).toBe(expectedNs[0]!.m);

      // Conversation query for Nuvemshop buyer: returns ONLY 1005002 (never profile-only 1005005, never internal id 5002).
      const nsBuyer = await createConversationFixture({
        orgId: ORG_A,
        contactPhone: "+5511982223333",
        verifiedSender: "+5511982223333",
      });
      const nsLookup = (await crmListContactOrders.handler(
        { contact_id: nsBuyer.contactId, limite: 10 },
        conversationCtx(ORG_A, nsBuyer.contactId, nsBuyer.conversationId),
      )) as { pedidos: Array<Record<string, unknown>> };
      expect(nsLookup.pedidos).toHaveLength(1);
      expect(nsLookup.pedidos[0]).toMatchObject({
        order_number: "1005002",
        external_provider: "nuvemshop",
        status: "paid",
        total_cents: 12000,
      });
      expect(nsLookup.pedidos[0]).not.toHaveProperty("external_id");
      expect(nsLookup.pedidos[0]).not.toHaveProperty("id");
      expect(JSON.stringify(nsLookup)).not.toContain('"5002"');
      expect(JSON.stringify(nsLookup)).not.toContain("1005005");
      expect(JSON.stringify(nsLookup)).not.toContain("Nome Nuvemshop Secreto");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("LGPD erasure and deletion on orders.buyer_phone_mark", () => {
  it.each(["anonymise", "delete"] as const)(
    "%s removes usable marks across primary, extra contact_phones, absorbed contacts, loose and shared-phone orders, resists redelivery, and preserves isolation",
    async (mode) => {
      const orgLocal = randomUUID();
      const orgOther = randomUUID();
      await pool.query(
        `insert into organizations (id, slug, legal_name, display_name)
         values ($1, $2, 'LGPD Local', 'LGPD Local'), ($3, $4, 'LGPD Other', 'LGPD Other')`,
        [orgLocal, `lgpd-l-${orgLocal.slice(0, 8)}`, orgOther, `lgpd-o-${orgOther.slice(0, 8)}`],
      );

      const pMain = "+5511955550001";
      const pMainVariant = "+551155550001";
      const pExtra = "+5511955550002";
      const pAbsorbed = "+5511955550003";
      const pUnrelated = "+5511955550099";

      const mainId = randomUUID();
      const absorbedId = randomUUID();
      const otherContactId = randomUUID();
      await pool.query(
        `insert into contacts (id, organization_id, name, phone_number)
         values
           ($1, $4, 'Titular Principal', $5),
           ($2, $4, 'Titular Absorvido', $6),
           ($3, $4, 'Outro Titular Partilhado', $7)`,
        [mainId, absorbedId, otherContactId, orgLocal, pMain, pAbsorbed, pMainVariant],
      );
      await pool.query(`update contacts set is_merged_into = $1, merged_at = now() where id = $2`, [
        mainId,
        absorbedId,
      ]);
      await pool.query(
        `insert into contact_phones (organization_id, contact_id, phone_number)
         values ($1, $2, $3)`,
        [orgLocal, mainId, pExtra],
      );

      const { rows: mk } = await pool.query<{
        mMain: string;
        mExtra: string;
        mAbs: string;
        mUnrel: string;
        mOtherOrg: string;
      }>(
        `select
           public.fn_order_buyer_phone_mark($1, $3) as "mMain",
           public.fn_order_buyer_phone_mark($1, $4) as "mExtra",
           public.fn_order_buyer_phone_mark($1, $5) as "mAbs",
           public.fn_order_buyer_phone_mark($1, $6) as "mUnrel",
           public.fn_order_buyer_phone_mark($2, $3) as "mOtherOrg"`,
        [orgLocal, orgOther, pMain, pExtra, pAbsorbed, pUnrelated],
      );
      const { mMain, mExtra, mAbs, mUnrel, mOtherOrg } = mk[0]!;
      expect(mMain).toMatch(/^[0-9a-f]{64}$/);

      const oldTs = "2026-12-01T10:00:00.000Z";
      await pool.query(
        `insert into orders (organization_id, external_provider, external_id, contact_id, buyer_phone_mark, status, total_cents, currency, ordered_at, updated_at, payload)
         values
           ($1, 'yampi', 'direct-main', $3, $5, 'paid', 10000, 'BRL', now(), $10, '{"platform":"yampi","number":"2001"}'::jsonb),
           ($1, 'yampi', 'direct-abs',  $4, $7, 'paid', 11000, 'BRL', now(), $10, '{"platform":"yampi","number":"2002"}'::jsonb),
           ($1, 'yampi', 'loose-extra', null, $6, 'paid', 12000, 'BRL', now(), $10, '{"platform":"yampi","number":"2003"}'::jsonb),
           ($1, 'yampi', 'loose-abs',   null, $7, 'paid', 13000, 'BRL', now(), $10, '{"platform":"yampi","number":"2004"}'::jsonb),
           ($1, 'yampi', 'shared-other', $11, $5, 'paid', 14000, 'BRL', now(), $10, '{"platform":"yampi","number":"2005"}'::jsonb),
           ($1, 'yampi', 'same-org-diff', null, $8, 'paid', 15000, 'BRL', now(), $10, '{"platform":"yampi","number":"2006"}'::jsonb),
           ($2, 'yampi', 'other-org-same', null, $9, 'paid', 16000, 'BRL', now(), $10, '{"platform":"yampi","number":"2007"}'::jsonb)`,
        [
          orgLocal,
          orgOther,
          mainId,
          absorbedId,
          mMain,
          mExtra,
          mAbs,
          mUnrel,
          mOtherOrg,
          oldTs,
          otherContactId,
        ],
      );

      // Control: real non-NULL marks exist before the operation.
      const before = await pool.query<{ external_id: string; buyer_phone_mark: string | null }>(
        "select external_id, buyer_phone_mark from orders where organization_id in ($1, $2)",
        [orgLocal, orgOther],
      );
      expect(before.rows.every((r) => /^[0-9a-f]{64}$/.test(r.buyer_phone_mark ?? ""))).toBe(true);

      // Execute the real erasure/deletion path and drain the queue.
      if (mode === "anonymise") {
        await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, null)", [
          orgLocal,
          mainId,
        ]);
      } else {
        await pool.query("select public.fn_apagar_contato_com_historico($1, $2)", [
          mainId,
          orgLocal,
        ]);
      }
      sql(`update public.event_log set status='done' where organization_id='${orgLocal}';
           update public.lgpd_apagamentos_pendentes set next_attempt_at=now() where organization_id='${orgLocal}';`);
      tratarFila();

      const snap = async () => {
        const { rows } = await pool.query<{
          external_id: string;
          contact_id: string | null;
          buyer_phone_mark: string | null;
          is_anonymized: boolean;
          total_cents: number;
          updated_at: Date;
        }>(
          `select external_id, contact_id, buyer_phone_mark, is_anonymized, total_cents::int as total_cents, updated_at
             from orders where organization_id in ($1, $2)`,
          [orgLocal, orgOther],
        );
        return Object.fromEntries(rows.map((r) => [r.external_id, r]));
      };

      const after = await snap();
      const expectedDirect = mode === "anonymise" ? null : "invalidated";
      expect(after["direct-main"]!.buyer_phone_mark).toBe(expectedDirect);
      expect(after["direct-main"]!.contact_id).toBeNull();
      expect(after["direct-abs"]!.buyer_phone_mark).toBe(expectedDirect);
      expect(after["direct-abs"]!.contact_id).toBeNull();
      // Loose orders matching extra & absorbed phones -> invalidated, commercial fields kept, updated_at advanced.
      expect(after["loose-extra"]!.buyer_phone_mark).toBe("invalidated");
      expect(after["loose-extra"]!.total_cents).toBe(12000);
      expect(after["loose-extra"]!.updated_at.getTime()).toBeGreaterThan(Date.parse(oldTs));
      expect(after["loose-abs"]!.buyer_phone_mark).toBe("invalidated");
      // Shared phone on another contact in same org -> invalidated, contact_id & commercial fields preserved.
      expect(after["shared-other"]!.buyer_phone_mark).toBe("invalidated");
      expect(after["shared-other"]!.contact_id).toBe(otherContactId);
      expect(after["shared-other"]!.is_anonymized).toBe(false);
      expect(after["shared-other"]!.total_cents).toBe(14000);
      // Unrelated phone in same org and same phone in another org -> untouched.
      expect(after["same-org-diff"]!.buyer_phone_mark).toBe(mUnrel);
      expect(after["other-org-same"]!.buyer_phone_mark).toBe(mOtherOrg);

      // Shared-phone effect: automatic conversation lookup for otherContactId no longer surfaces shared-other,
      // while staff outside conversation still reads it with full commercial data intact.
      const sharedSess = randomUUID();
      const sharedConv = randomUUID();
      await pool.query(
        `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
         values ($1, $2, $3, '\\x00'::bytea)`,
        [sharedSess, orgLocal, `sh-${sharedSess.slice(0, 8)}`],
      );
      await pool.query(
        `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
         values ($1, $2, $3, $4, 'open', false)`,
        [sharedConv, orgLocal, otherContactId, sharedSess],
      );
      await pool.query(
        `insert into messages (organization_id, conversation_id, contact_id, channel_session_id, direction, type, body, metadata, sent_at, created_at)
         values ($1, $2, $3, $4, 'inbound', 'text', 'meu pedido?', $5::jsonb, now(), now())`,
        [
          orgLocal,
          sharedConv,
          otherContactId,
          sharedSess,
          JSON.stringify({ remetente_comprovado: pMain }),
        ],
      );
      const sharedAuto = (await crmListContactOrders.handler(
        { contact_id: otherContactId, limite: 10 },
        conversationCtx(orgLocal, otherContactId, sharedConv),
      )) as { pedidos: unknown[] };
      expect(sharedAuto.pedidos).toEqual([]);
      const sharedStaff = (await crmListContactOrders.handler(
        { contact_id: otherContactId, limite: 10 },
        {
          organizationId: orgLocal,
          role: "agent",
          actor: { type: "api_token", id: "tok-staff" },
          apiTokenId: "tok-staff",
          requestId: "req-staff",
          supabase: db.client as never,
        } as McpContext,
      )) as { pedidos: Array<Record<string, unknown>> };
      expect(sharedStaff.pedidos.map((p) => p.external_id)).toEqual(["shared-other"]);

      // Store redelivery of the same orders (direct-main & loose-extra) must NOT re-attach the erased phone mark.
      await pool.query(
        `update orders set buyer_phone_mark = $2, status = 'shipped'
          where organization_id = $1 and external_id in ('direct-main', 'loose-extra')`,
        [orgLocal, mMain],
      );
      const afterRedelivery = await snap();
      expect(afterRedelivery["direct-main"]!.buyer_phone_mark).toBe(expectedDirect);
      expect(afterRedelivery["loose-extra"]!.buyer_phone_mark).toBe("invalidated");

      // Repeating cleanup keeps the exact same result.
      if (mode === "anonymise") {
        await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, null)", [
          orgLocal,
          mainId,
        ]);
      } else {
        await pool.query("select public.fn_apagar_contato_com_historico($1, $2)", [
          mainId,
          orgLocal,
        ]);
      }
      const afterRepeat = await snap();
      expect(afterRepeat["direct-main"]!.buyer_phone_mark).toBe(expectedDirect);
      expect(afterRepeat["loose-extra"]!.buyer_phone_mark).toBe("invalidated");

      // Brand-new legitimate purchase (new external_id) is NOT blocked by invalidating old orders.
      await pool.query(
        `insert into orders (organization_id, external_provider, external_id, buyer_phone_mark, status, total_cents, currency, ordered_at)
         values ($1, 'yampi', 'brand-new-order', $2, 'paid', 19900, 'BRL', now())`,
        [orgLocal, mMain],
      );
      const { rows: brandNew } = await pool.query<{ buyer_phone_mark: string | null }>(
        "select buyer_phone_mark from orders where organization_id = $1 and external_id = 'brand-new-order'",
        [orgLocal],
      );
      expect(brandNew[0]?.buyer_phone_mark).toBe(mMain);
    },
  );

  it.each(["anonymise", "delete"] as const)(
    "%s without encryption key completes request, empties queue, invalidates active org marks while preserving other contacts' commercial data and other orgs, blocks lookup after key returns, and allows new purchases",
    async (mode) => {
      const orgLocal = randomUUID();
      const orgOther = randomUUID();
      const cTarget = randomUUID();
      const cOther = randomUUID();
      const reqId = randomUUID();
      const pTarget = mode === "anonymise" ? "+5511944440011" : "+5511944440012";
      const pOther = mode === "anonymise" ? "+5511944440091" : "+5511944440092";
      const oldTs = "2026-12-01T10:00:00.000Z";

      await pool.query(
        `insert into organizations (id, slug, legal_name, display_name)
         values ($1, $2, 'NoKey Local', 'NoKey Local'), ($3, $4, 'NoKey Other', 'NoKey Other')`,
        [orgLocal, `nk-l-${orgLocal.slice(0, 8)}`, orgOther, `nk-o-${orgOther.slice(0, 8)}`],
      );
      await pool.query(
        `insert into contacts (id, organization_id, name, phone_number)
         values ($1, $3, 'Titular Alvo', $4), ($2, $3, 'Outro Cliente', $5)`,
        [cTarget, cOther, orgLocal, pTarget, pOther],
      );

      const { rows: mk } = await pool.query<{ mTarget: string; mOther: string; mOtherOrg: string }>(
        `select
           public.fn_order_buyer_phone_mark($1, $3) as "mTarget",
           public.fn_order_buyer_phone_mark($1, $4) as "mOther",
           public.fn_order_buyer_phone_mark($2, $3) as "mOtherOrg"`,
        [orgLocal, orgOther, pTarget, pOther],
      );
      const { mTarget, mOther, mOtherOrg } = mk[0]!;
      expect(mTarget).toMatch(/^[0-9a-f]{64}$/);
      expect(mOther).toMatch(/^[0-9a-f]{64}$/);
      expect(mOtherOrg).toMatch(/^[0-9a-f]{64}$/);

      await pool.query(
        `insert into orders (organization_id, external_provider, external_id, contact_id, buyer_phone_mark, status, total_cents, currency, ordered_at, updated_at, payload)
         values
           ($1, 'yampi', 'nk-direct', $3, $5, 'paid', 5000, 'BRL', now(), $8, '{"platform":"yampi","number":"9100"}'::jsonb),
           ($1, 'yampi', 'nk-loose',  null, $5, 'paid', 6000, 'BRL', now(), $8, '{"platform":"yampi","number":"9101"}'::jsonb),
           ($1, 'yampi', 'nk-other-contact', $4, $6, 'paid', 8500, 'BRL', now(), $8, '{"platform":"yampi","number":"9102"}'::jsonb),
           ($2, 'yampi', 'nk-other-org', null, $7, 'paid', 9500, 'BRL', now(), $8, '{"platform":"yampi","number":"9103"}'::jsonb)`,
        [orgLocal, orgOther, cTarget, cOther, mTarget, mOther, mOtherOrg, oldTs],
      );
      await pool.query(
        `insert into lgpd_requests (id, organization_id, contact_id, request_type, source, status, due_at, result)
         values ($1, $2, $3, 'redact', 'manual', 'processing', now(), $4::jsonb)`,
        [reqId, orgLocal, cTarget, JSON.stringify({ aguarda_vinculos: true, contact_id: cTarget })],
      );

      await setKey(null);
      try {
        if (mode === "anonymise") {
          await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, $3)", [
            orgLocal,
            cTarget,
            reqId,
          ]);
        } else {
          await pool.query("select public.fn_apagar_contato_com_historico($1, $2)", [
            cTarget,
            orgLocal,
          ]);
        }
        sql(`update public.event_log set status='done' where organization_id='${orgLocal}';
             update public.lgpd_apagamentos_pendentes set next_attempt_at=now() where organization_id='${orgLocal}';`);
        tratarFila();

        // Case (a): erasure completes, request is completed, queue is empty, loose mark is 'invalidated'.
        const { rows: reqRows } = await pool.query<{
          status: string;
          error_message: string | null;
        }>("select status, error_message from lgpd_requests where id = $1", [reqId]);
        expect(reqRows[0]).toEqual({ status: "completed", error_message: null });

        const { rows: qRows } = await pool.query(
          "select id, status, last_error from lgpd_apagamentos_pendentes where organization_id = $1",
          [orgLocal],
        );
        expect(qRows).toHaveLength(0);

        const { rows: ordRows } = await pool.query<{
          external_id: string;
          contact_id: string | null;
          buyer_phone_mark: string | null;
          is_anonymized: boolean;
          status: string;
          total_cents: number;
          payload: Record<string, unknown>;
          updated_at: Date;
        }>(
          `select external_id, contact_id, buyer_phone_mark, is_anonymized, status,
                  total_cents::int as total_cents, payload, updated_at
             from orders where organization_id in ($1, $2)`,
          [orgLocal, orgOther],
        );
        const byExt = Object.fromEntries(ordRows.map((r) => [r.external_id, r]));

        expect(byExt["nk-direct"]!.buyer_phone_mark).toBe(
          mode === "anonymise" ? null : "invalidated",
        );
        expect(byExt["nk-loose"]!.buyer_phone_mark).toBe("invalidated");
        expect(byExt["nk-loose"]!.updated_at.getTime()).toBeGreaterThan(Date.parse(oldTs));

        // Case (d): another contact in the same org loses automatic lookup only; contact_id, is_anonymized, commercial data stay intact.
        expect(byExt["nk-other-contact"]!.buyer_phone_mark).toBe("invalidated");
        expect(byExt["nk-other-contact"]!.contact_id).toBe(cOther);
        expect(byExt["nk-other-contact"]!.is_anonymized).toBe(false);
        expect(byExt["nk-other-contact"]!.status).toBe("paid");
        expect(byExt["nk-other-contact"]!.total_cents).toBe(8500);
        expect(byExt["nk-other-contact"]!.payload).toEqual({ platform: "yampi", number: "9102" });
        expect(byExt["nk-other-contact"]!.updated_at.getTime()).toBeGreaterThan(Date.parse(oldTs));

        // Case (e): another organization's marks remain completely intact.
        expect(byExt["nk-other-org"]!.buyer_phone_mark).toBe(mOtherOrg);

        // Staff outside conversation still reads the other contact's order.
        const staffView = (await crmListContactOrders.handler({ contact_id: cOther, limite: 10 }, {
          organizationId: orgLocal,
          role: "agent",
          actor: { type: "api_token", id: "tok-staff" },
          apiTokenId: "tok-staff",
          requestId: "req-staff",
          supabase: db.client as never,
        } as McpContext)) as { pedidos: Array<Record<string, unknown>> };
        expect(staffView.pedidos.map((p) => p.external_id)).toEqual(["nk-other-contact"]);
      } finally {
        await setKey(KEY);
      }

      // Case (c): once the key returns, conversation lookup with the erased phone does not return the invalidated order.
      const erasedLookupFx = await createConversationFixture({
        orgId: orgLocal,
        contactPhone: pTarget,
        verifiedSender: pTarget,
      });
      const erasedAuto = (await crmListContactOrders.handler(
        { contact_id: erasedLookupFx.contactId, limite: 10 },
        conversationCtx(orgLocal, erasedLookupFx.contactId, erasedLookupFx.conversationId),
      )) as { pedidos: unknown[] };
      expect(erasedAuto.pedidos).toEqual([]);

      // Confirm (d) automatic lookup is also disabled for the other contact's invalidated order after key returns.
      const otherSess = randomUUID();
      const otherConv = randomUUID();
      await pool.query(
        `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
         values ($1, $2, $3, '\\x00'::bytea)`,
        [otherSess, orgLocal, `nk-s-${otherSess.slice(0, 8)}`],
      );
      await pool.query(
        `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
         values ($1, $2, $3, $4, 'open', false)`,
        [otherConv, orgLocal, cOther, otherSess],
      );
      await pool.query(
        `insert into messages (organization_id, conversation_id, contact_id, channel_session_id, direction, type, body, metadata, sent_at, created_at)
         values ($1, $2, $3, $4, 'inbound', 'text', 'meu pedido?', $5::jsonb, now(), now())`,
        [orgLocal, otherConv, cOther, otherSess, JSON.stringify({ remetente_comprovado: pOther })],
      );
      const otherAuto = (await crmListContactOrders.handler(
        { contact_id: cOther, limite: 10 },
        conversationCtx(orgLocal, cOther, otherConv),
      )) as { pedidos: unknown[] };
      expect(otherAuto.pedidos).toEqual([]);

      // Case (g): a new purchase created after the key returns receives a valid mark and is found in conversation lookup.
      const { rows: newMarkRows } = await pool.query<{ m: string }>(
        "select public.fn_order_buyer_phone_mark($1, $2) as m",
        [orgLocal, pTarget],
      );
      expect(newMarkRows[0]?.m).toMatch(/^[0-9a-f]{64}$/);
      await pool.query(
        `insert into orders (organization_id, external_provider, external_id, buyer_phone_mark, status, total_cents, currency, ordered_at, payload)
         values ($1, 'yampi', 'nk-new-after-key', $2, 'paid', 19900, 'BRL', now(), '{"platform":"yampi","number":"9202"}'::jsonb)`,
        [orgLocal, newMarkRows[0]!.m],
      );
      const afterNew = (await crmListContactOrders.handler(
        { contact_id: erasedLookupFx.contactId, limite: 10 },
        conversationCtx(orgLocal, erasedLookupFx.contactId, erasedLookupFx.conversationId),
      )) as { pedidos: Array<Record<string, unknown>> };
      expect(afterNew.pedidos).toHaveLength(1);
      expect(afterNew.pedidos[0]).toMatchObject({
        order_number: "9202",
        total_cents: 19900,
        status: "paid",
      });
    },
  );

  it.each(["anonymise", "delete"] as const)(
    "%s re-approved through the worker resume path without and with the key keeps loose marks invalidated",
    async (mode) => {
      const orgLocal = randomUUID();
      const cTarget = randomUUID();
      const reqId = randomUUID();
      const pTarget = mode === "anonymise" ? "+5511944440021" : "+5511944440022";

      await pool.query(
        "insert into organizations (id, slug, legal_name, display_name) values ($1, $2, 'Resume Org', 'Resume Org')",
        [orgLocal, `res-${orgLocal.slice(0, 8)}`],
      );
      await pool.query(
        "insert into contacts (id, organization_id, name, phone_number) values ($1, $2, 'Titular Retomada', $3)",
        [cTarget, orgLocal, pTarget],
      );
      const { rows: mk } = await pool.query<{ m: string }>(
        "select public.fn_order_buyer_phone_mark($1, $2) as m",
        [orgLocal, pTarget],
      );
      await pool.query(
        `insert into orders (organization_id, external_provider, external_id, buyer_phone_mark, status, total_cents, currency, ordered_at)
         values ($1, 'yampi', 'resume-loose', $2, 'paid', 7000, 'BRL', now())`,
        [orgLocal, mk[0]!.m],
      );
      await pool.query(
        `insert into lgpd_requests (id, organization_id, contact_id, request_type, source, status, due_at, result)
         values ($1, $2, $3, 'redact', 'manual', 'processing', now(), $4::jsonb)`,
        [reqId, orgLocal, cTarget, JSON.stringify({ aguarda_vinculos: true, contact_id: cTarget })],
      );

      const reApproveViaWorkerPath = async () => {
        await pool.query(
          `update lgpd_requests
              set status = 'processing',
                  error_message = null,
                  result = $2::jsonb
            where id = $1`,
          [
            reqId,
            JSON.stringify({
              already_anonymized: true,
              contact_id: cTarget,
              aguarda_vinculos: true,
            }),
          ],
        );
        await pool.query("select public.fn_lgpd_retomar_apagamento($1, $2)", [orgLocal, cTarget]);
        sql(`update public.event_log set status='done' where organization_id='${orgLocal}';
             update public.lgpd_apagamentos_pendentes set next_attempt_at=now() where organization_id='${orgLocal}';`);
        tratarFila();
      };

      await setKey(null);
      try {
        if (mode === "anonymise") {
          await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, $3)", [
            orgLocal,
            cTarget,
            reqId,
          ]);
        } else {
          await pool.query("select public.fn_apagar_contato_com_historico($1, $2)", [
            cTarget,
            orgLocal,
          ]);
        }
        sql(`update public.event_log set status='done' where organization_id='${orgLocal}';
             update public.lgpd_apagamentos_pendentes set next_attempt_at=now() where organization_id='${orgLocal}';`);
        tratarFila();

        // Case (b) pass 1: re-approve while key is still absent.
        await reApproveViaWorkerPath();

        const { rows: reqNoKey } = await pool.query<{ status: string }>(
          "select status from lgpd_requests where id = $1",
          [reqId],
        );
        expect(reqNoKey[0]?.status).toBe("completed");
        const { rows: qNoKey } = await pool.query(
          "select id from lgpd_apagamentos_pendentes where organization_id = $1",
          [orgLocal],
        );
        expect(qNoKey).toHaveLength(0);
        const { rows: ordNoKey } = await pool.query<{ buyer_phone_mark: string | null }>(
          "select buyer_phone_mark from orders where organization_id = $1 and external_id = 'resume-loose'",
          [orgLocal],
        );
        expect(ordNoKey[0]?.buyer_phone_mark).toBe("invalidated");
      } finally {
        await setKey(KEY);
      }

      // Case (b) pass 2: re-approve after key returns; mark remains invalidated.
      await reApproveViaWorkerPath();

      const { rows: reqWithKey } = await pool.query<{ status: string }>(
        "select status from lgpd_requests where id = $1",
        [reqId],
      );
      expect(reqWithKey[0]?.status).toBe("completed");
      const { rows: qWithKey } = await pool.query(
        "select id from lgpd_apagamentos_pendentes where organization_id = $1",
        [orgLocal],
      );
      expect(qWithKey).toHaveLength(0);
      const { rows: ordWithKey } = await pool.query<{ buyer_phone_mark: string | null }>(
        "select buyer_phone_mark from orders where organization_id = $1 and external_id = 'resume-loose'",
        [orgLocal],
      );
      expect(ordWithKey[0]?.buyer_phone_mark).toBe("invalidated");
    },
  );

  it("treats keys shorter than 32 characters as unavailable during erasure and keeps other orgs intact", async () => {
    const orgShort = randomUUID();
    const orgOther = randomUUID();
    const cShort = randomUUID();
    const reqShort = randomUUID();
    const pShort = "+5511944440031";

    await pool.query(
      `insert into organizations (id, slug, legal_name, display_name)
       values ($1, $2, 'ShortKey Local', 'ShortKey Local'), ($3, $4, 'ShortKey Other', 'ShortKey Other')`,
      [orgShort, `sk-l-${orgShort.slice(0, 8)}`, orgOther, `sk-o-${orgOther.slice(0, 8)}`],
    );
    await pool.query(
      "insert into contacts (id, organization_id, name, phone_number) values ($1, $2, 'Titular Chave Curta', $3)",
      [cShort, orgShort, pShort],
    );
    const { rows: mk } = await pool.query<{ mLocal: string; mOther: string }>(
      `select
         public.fn_order_buyer_phone_mark($1, $3) as "mLocal",
         public.fn_order_buyer_phone_mark($2, $3) as "mOther"`,
      [orgShort, orgOther, pShort],
    );
    await pool.query(
      `insert into orders (organization_id, external_provider, external_id, buyer_phone_mark, status, total_cents, currency, ordered_at)
       values
         ($1, 'yampi', 'short-key-loose', $3, 'paid', 4000, 'BRL', now()),
         ($2, 'yampi', 'short-key-other-org', $4, 'paid', 4000, 'BRL', now())`,
      [orgShort, orgOther, mk[0]!.mLocal, mk[0]!.mOther],
    );
    await pool.query(
      `insert into lgpd_requests (id, organization_id, contact_id, request_type, source, status, due_at, result)
       values ($1, $2, $3, 'redact', 'manual', 'processing', now(), $4::jsonb)`,
      [reqShort, orgShort, cShort, JSON.stringify({ aguarda_vinculos: true, contact_id: cShort })],
    );

    await setKey("short-key-under-32-chars");
    try {
      await pool.query("select public.fn_apagar_contato_com_historico($1, $2)", [cShort, orgShort]);
      sql(`update public.event_log set status='done' where organization_id='${orgShort}';
           update public.lgpd_apagamentos_pendentes set next_attempt_at=now() where organization_id='${orgShort}';`);
      tratarFila();

      const { rows: reqRows } = await pool.query<{ status: string }>(
        "select status from lgpd_requests where id = $1",
        [reqShort],
      );
      expect(reqRows[0]?.status).toBe("completed");
      const { rows: qRows } = await pool.query(
        "select id from lgpd_apagamentos_pendentes where organization_id = $1",
        [orgShort],
      );
      expect(qRows).toHaveLength(0);
      const { rows: ordRows } = await pool.query<{
        external_id: string;
        buyer_phone_mark: string | null;
      }>("select external_id, buyer_phone_mark from orders where organization_id in ($1, $2)", [
        orgShort,
        orgOther,
      ]);
      const byExt = Object.fromEntries(ordRows.map((r) => [r.external_id, r.buyer_phone_mark]));
      expect(byExt["short-key-loose"]).toBe("invalidated");
      expect(byExt["short-key-other-org"]).toBe(mk[0]!.mOther);
    } finally {
      await setKey(KEY);
    }
  });

  it.each([
    ["anonymise", true],
    ["anonymise", false],
    ["delete_with_history", true],
    ["delete_with_history", false],
    ["direct_delete", true],
    ["direct_delete", false],
  ] as const)(
    "email-only contact (%s, withKey=%s) invalidates loose orders sharing the linked order's mark while keeping other clients and other orgs intact",
    async (path, withKey) => {
      const orgLocal = randomUUID();
      const orgOther = randomUUID();
      const cEmailOnly = randomUUID();
      const cOther = randomUUID();
      const suffix = `${path === "anonymise" ? "1" : path === "delete_with_history" ? "2" : "3"}${withKey ? "1" : "2"}`;
      const pTarget = `+55119444477${suffix}`;
      const pOther = `+55119444488${suffix}`;
      const oldTs = "2026-12-01T10:00:00.000Z";

      await pool.query(
        `insert into organizations (id, slug, legal_name, display_name)
         values ($1, $2, 'EmailOnly Local', 'EmailOnly Local'), ($3, $4, 'EmailOnly Other', 'EmailOnly Other')`,
        [orgLocal, `eo-l-${orgLocal.slice(0, 8)}`, orgOther, `eo-o-${orgOther.slice(0, 8)}`],
      );
      await pool.query(
        `insert into contacts (id, organization_id, name, email, phone_number)
         values
           ($1, $3, 'Comprador Sem Telefone', $4, null),
           ($2, $3, 'Outro Cliente', null, $5)`,
        [cEmailOnly, cOther, orgLocal, `buyer-${suffix}@example.com`, pOther],
      );

      const { rows: mk } = await pool.query<{
        mTarget: string;
        mOther: string;
        mOtherOrg: string;
      }>(
        `select
           public.fn_order_buyer_phone_mark($1, $3) as "mTarget",
           public.fn_order_buyer_phone_mark($1, $4) as "mOther",
           public.fn_order_buyer_phone_mark($2, $3) as "mOtherOrg"`,
        [orgLocal, orgOther, pTarget, pOther],
      );
      const { mTarget, mOther, mOtherOrg } = mk[0]!;
      expect(mTarget).toMatch(/^[0-9a-f]{64}$/);
      expect(mOther).toMatch(/^[0-9a-f]{64}$/);
      expect(mOtherOrg).toMatch(/^[0-9a-f]{64}$/);

      await pool.query(
        `insert into orders (organization_id, external_provider, external_id, contact_id, buyer_phone_mark, status, total_cents, currency, ordered_at, updated_at, payload)
         values
           ($1, 'yampi', 'em-direct',       $3,   $5, 'paid', 7000, 'BRL', now(), $8, '{"platform":"yampi","number":"9300"}'::jsonb),
           ($1, 'yampi', 'em-loose',        null, $5, 'paid', 7500, 'BRL', now(), $8, '{"platform":"yampi","number":"9301"}'::jsonb),
           ($1, 'yampi', 'em-other-client', $4,   $6, 'paid', 8500, 'BRL', now(), $8, '{"platform":"yampi","number":"9302"}'::jsonb),
           ($2, 'yampi', 'em-other-org',    null, $7, 'paid', 9500, 'BRL', now(), $8, '{"platform":"yampi","number":"9303"}'::jsonb)`,
        [orgLocal, orgOther, cEmailOnly, cOther, mTarget, mOther, mOtherOrg, oldTs],
      );

      if (!withKey) {
        await setKey(null);
      }
      try {
        if (path === "anonymise") {
          await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, null)", [
            orgLocal,
            cEmailOnly,
          ]);
        } else if (path === "delete_with_history") {
          await pool.query("select public.fn_apagar_contato_com_historico($1, $2)", [
            cEmailOnly,
            orgLocal,
          ]);
        } else {
          await pool.query("delete from contacts where id = $1 and organization_id = $2", [
            cEmailOnly,
            orgLocal,
          ]);
        }
        sql(`update public.event_log set status='done' where organization_id='${orgLocal}';
             update public.lgpd_apagamentos_pendentes set next_attempt_at=now() where organization_id='${orgLocal}';`);
        tratarFila();

        const { rows: ordRows } = await pool.query<{
          external_id: string;
          contact_id: string | null;
          buyer_phone_mark: string | null;
          is_anonymized: boolean;
          status: string;
          total_cents: number;
          updated_at: Date;
        }>(
          `select external_id, contact_id, buyer_phone_mark, is_anonymized, status,
                  total_cents::int as total_cents, updated_at
             from orders where organization_id in ($1, $2)`,
          [orgLocal, orgOther],
        );
        const byExt = Object.fromEntries(ordRows.map((r) => [r.external_id, r]));

        expect(byExt["em-direct"]!.buyer_phone_mark).toBe(
          path === "anonymise" ? null : "invalidated",
        );
        expect(byExt["em-loose"]!.buyer_phone_mark).toBe("invalidated");
        expect(byExt["em-loose"]!.is_anonymized).toBe(false);
        expect(byExt["em-loose"]!.status).toBe("paid");
        expect(byExt["em-loose"]!.total_cents).toBe(7500);
        expect(byExt["em-loose"]!.updated_at.getTime()).toBeGreaterThan(Date.parse(oldTs));

        expect(byExt["em-other-client"]!.buyer_phone_mark).toBe(mOther);
        expect(byExt["em-other-client"]!.contact_id).toBe(cOther);
        expect(byExt["em-other-org"]!.buyer_phone_mark).toBe(mOtherOrg);
      } finally {
        await setKey(KEY);
      }

      const lookupFx = await createConversationFixture({
        orgId: orgLocal,
        contactPhone: pTarget,
        verifiedSender: pTarget,
      });
      const lookupRes = (await crmListContactOrders.handler(
        { contact_id: lookupFx.contactId, limite: 10 },
        conversationCtx(orgLocal, lookupFx.contactId, lookupFx.conversationId),
      )) as { pedidos: unknown[] };
      expect(lookupRes.pedidos).toEqual([]);
    },
  );
});
