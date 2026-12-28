// @vitest-environment node
/** Body cap, request limit and uniform refusals of the public store receivers. */
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  integration: null as Record<string, unknown> | null,
  orgEnabled: true,
  decrypts: true,
  audits: 0,
  reads: 0,
  inserts: [] as Array<Record<string, unknown>>,
  emits: 0,
}));

vi.mock("@/lib/instalacao/porta-de-modulo", () => import("@/tests/helpers/module-door-readable"));
vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: vi.fn(async (_db: unknown, _m: string, org?: string) => (org ? h.orgEnabled : true)),
}));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => {
    h.audits += 1;
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        update: () => q,
        insert: (row: Record<string, unknown>) => (h.inserts.push(row), q),
        single: async () => ({ data: { id: `notice-${h.inserts.length}` }, error: null }),
        maybeSingle: async () => {
          h.reads += 1;
          return { data: h.integration, error: null };
        },
      };
      return q;
    },
    rpc: async (fn: string) => {
      if (fn === "emit_event") h.emits += 1;
      return { data: h.decrypts ? "store-secret-0001" : null, error: null };
    },
  }),
}));

import { POST as lojaIntegrada } from "@/app/api/v1/webhooks/loja-integrada/[event]/route";
import { storeLimit } from "@/lib/webhooks/store-receiver";
import { POST as yampi } from "@/app/api/v1/webhooks/yampi/[token]/route";

const yaFrom = (from: string) =>
  yampi(
    new NextRequest(`https://crm.example.com/api/v1/webhooks/yampi/${"c".repeat(48)}`, {
      method: "POST",
      headers: { "x-forwarded-for": from },
      body: "{}",
    }),
    { params: Promise.resolve({ token: "c".repeat(48) }) },
  );

const BIG = "x".repeat(2 * 1024 * 1024 + 1);
let ip = 0;

const li = (body = '{"id":1}', from = `10.0.0.${++ip}`) =>
  lojaIntegrada(
    new NextRequest("https://crm.example.com/api/v1/webhooks/loja-integrada/pedido-criado", {
      method: "POST",
      headers: {
        "x-loja-integrada-loja": "12345",
        "x-loja-integrada-token": "wrong-secret",
        "x-forwarded-for": from,
      },
      body,
    }),
    { params: Promise.resolve({ event: "pedido-criado" }) },
  );

const ya = (token: string, body = '{"event":"order.created"}') =>
  yampi(
    new NextRequest(`https://crm.example.com/api/v1/webhooks/yampi/${token}`, {
      method: "POST",
      body,
    }),
    { params: Promise.resolve({ token }) },
  );

// The limiter counts per clock minute: a minute turning mid-test would restart the count.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  h.integration = { id: "i", organization_id: "org-1", webhook_secret_encrypted: "enc" };
  h.orgEnabled = true;
  h.decrypts = true;
  h.audits = 0;
  h.reads = 0;
  h.inserts = [];
  h.emits = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("public store receivers", () => {
  it("refuse a body above 2 MB with 413", async () => {
    const big = new NextRequest("https://crm.example.com/api/v1/webhooks/loja-integrada/pedido-criado", {
      method: "POST",
      headers: { "x-loja-integrada-loja": "12345", "x-loja-integrada-token": "store-secret-0001" },
      body: BIG,
    });
    expect((await lojaIntegrada(big, { params: Promise.resolve({ event: "pedido-criado" }) })).status).toBe(413);
    expect((await ya("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", BIG)).status).toBe(413);
  });

  it("refuse a malformed Yampi token before the database, and an unknown one before the body", async () => {
    expect((await ya("not-a-token-but-long-enough")).status).toBe(404);
    expect(h.reads).toBe(0);
    h.integration = null;
    const unread = new NextRequest(`https://crm.example.com/api/v1/webhooks/yampi/${"d".repeat(48)}`, {
      method: "POST",
      body: "{}",
    });
    await yampi(unread, { params: Promise.resolve({ token: "d".repeat(48) }) });
    expect(unread.bodyUsed).toBe(false);
  });

  const goodYa = (from: string) => {
    const body = '{"event":"order.created","resource":{"id":1}}';
    return yampi(
      new NextRequest(`https://crm.example.com/api/v1/webhooks/yampi/${"e".repeat(48)}`, {
        method: "POST",
        headers: {
          "x-forwarded-for": from,
          "x-yampi-hmac-sha256": createHmac("sha256", "store-secret-0001").update(body).digest("base64"),
        },
        body,
      }),
      { params: Promise.resolve({ token: "e".repeat(48) }) },
    );
  };
  const goodLi = (from: string) =>
    lojaIntegrada(
      new NextRequest("https://crm.example.com/api/v1/webhooks/loja-integrada/pedido-criado", {
        method: "POST",
        headers: {
          "x-loja-integrada-loja": "12345",
          "x-loja-integrada-token": "store-secret-0001",
          "x-forwarded-for": from,
        },
        body: '{"id":1}',
      }),
      { params: Promise.resolve({ event: "pedido-criado" }) },
    );
  const store = (org: string) =>
    (h.integration = { id: org, organization_id: org, webhook_secret_encrypted: "enc" });

  it.each([
    ["Yampi", goodYa, () => yaFrom("10.9.9.9")],
    ["Loja Integrada", goodLi, () => li("{}", "10.9.9.9")],
  ])("%s: the IP limit counts only strangers, never a valid store", async (name, good, stranger) => {
    h.integration = null;
    let last = await stranger();
    for (let i = 0; i < 600; i++) {
      last = await stranger();
    }
    expect(last.status).toBe(429);
    expect(last.headers.get("Retry-After")).toBe("60");
    store(`org-shared-${name}`);
    expect((await good("10.9.9.9")).status).toBe(200);
    expect(h.emits).toBe(1);
  });

  it.each([
    ["Yampi", goodYa],
    ["Loja Integrada", goodLi],
  ])("%s: a valid store over its own limit is stored and answered 200", async (name, good) => {
    store(`org-peak-${name}`);
    for (let i = 0; i < 600; i++) await good("10.8.8.8");
    h.inserts = [];
    h.emits = 0;
    expect((await good("10.8.8.8")).status).toBe(200);
    expect(h.emits).toBe(0);
    expect(h.inserts).toEqual([expect.objectContaining({ attempts: 1, processed_at: null })]);
  });

  it("cap a valid store at 6000 a minute", async () => {
    store("org-ceiling");
    for (let i = 0; i < 6000; i++) await storeLimit("org-ceiling");
    h.inserts = [];
    expect((await goodYa("10.7.7.7")).status).toBe(429);
    expect(h.inserts).toHaveLength(0);
  });

  it("refuse Loja Integrada without reading the body", async () => {
    const delivery = (headers: Record<string, string>) =>
      new NextRequest("https://crm.example.com/api/v1/webhooks/loja-integrada/pedido-criado", {
        method: "POST",
        headers: { "x-forwarded-for": "10.6.6.6", ...headers },
        body: "{}",
      });
    const ctx = { params: Promise.resolve({ event: "pedido-criado" }) };
    const noSecret = delivery({ "x-loja-integrada-loja": "12345" });
    expect((await lojaIntegrada(noSecret, ctx)).status).toBe(401);
    expect([noSecret.bodyUsed, h.reads]).toEqual([false, 0]);
    const wrong = delivery({ "x-loja-integrada-loja": "12345", "x-loja-integrada-token": "nope" });
    expect((await lojaIntegrada(wrong, ctx)).status).toBe(401);
    expect(wrong.bodyUsed).toBe(false);
  });

  it("stop reading bodies of a stranger that omits the store header", async () => {
    const delivery = () =>
      new NextRequest("https://crm.example.com/api/v1/webhooks/loja-integrada/pedido-criado", {
        method: "POST",
        headers: { "x-forwarded-for": "10.5.5.5", "x-loja-integrada-token": "nope" },
        body: '{"loja_id":"12345"}',
      });
    const ctx = { params: Promise.resolve({ event: "pedido-criado" }) };
    for (let i = 0; i < 600; i++) await lojaIntegrada(delivery(), ctx);
    const next = delivery();
    expect((await lojaIntegrada(next, ctx)).status).toBe(429);
    expect(next.bodyUsed).toBe(false);
  });

  it("answer unknown store, store without secret, wrong secret and module off alike", async () => {
    const seen = async () => {
      const r = await li();
      return [r.status, ((await r.json()) as { error: { code: string } }).error?.code];
    };
    const wrongSecret = await seen();
    h.integration = null;
    const unknown = await seen();
    h.integration = { id: "i", organization_id: "org-1", webhook_secret_encrypted: null };
    const noSecret = await seen();
    h.integration = { id: "i", organization_id: "org-1", webhook_secret_encrypted: "enc" };
    h.orgEnabled = false;
    const moduleOff = await seen();
    h.orgEnabled = true;
    h.decrypts = false;
    expect(await seen()).toEqual(wrongSecret);
    expect(wrongSecret).toEqual([401, "unauthenticated"]);
    expect([unknown, noSecret, moduleOff]).toEqual([wrongSecret, wrongSecret, wrongSecret]);
  });

  it.each([null, "\\x"])("refuse a Yampi delivery with 401 when no secret is configured (%j)", async (stored) => {
    h.integration = { id: "i", organization_id: "org-nosecret", webhook_secret_encrypted: stored };
    h.decrypts = false;
    expect((await ya("f".repeat(48))).status).toBe(401);
    expect(h.inserts).toHaveLength(0);
    expect(h.audits).toBe(1);
  });

  it("stop auditing refusals after a bounded number", async () => {
    h.integration = { id: "i", organization_id: "org-audit", webhook_secret_encrypted: "enc" };
    for (let i = 0; i < 30; i++) await li();
    expect(h.audits).toBe(10);
  });
});
