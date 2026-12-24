// @vitest-environment node
/** Body cap, request limit and uniform refusals of the public store receivers. */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  integration: null as Record<string, unknown> | null,
  orgEnabled: true,
  decrypts: true,
  audits: 0,
  reads: 0,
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
        maybeSingle: async () => {
          h.reads += 1;
          return { data: h.integration, error: null };
        },
      };
      return q;
    },
    rpc: async () => ({ data: h.decrypts ? "store-secret-0001" : null, error: null }),
  }),
}));

import { POST as lojaIntegrada } from "@/app/api/v1/webhooks/loja-integrada/[event]/route";
import { POST as yampi } from "@/app/api/v1/webhooks/yampi/[token]/route";

const BIG = "x".repeat(2 * 1024 * 1024 + 1);
let ip = 0;

const li = (body = '{"id":1}', from = `10.0.0.${++ip}`) =>
  lojaIntegrada(
    new NextRequest("https://crm.example.com/api/v1/webhooks/loja-integrada/pedido-criado", {
      method: "POST",
      headers: { "x-loja-integrada-loja": "12345", "x-forwarded-for": from },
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

beforeEach(() => {
  h.integration = { id: "i", organization_id: "org-1", webhook_secret_encrypted: "enc" };
  h.orgEnabled = true;
  h.decrypts = true;
  h.audits = 0;
  h.reads = 0;
});

describe("public store receivers", () => {
  it("refuse a body above 2 MB with 413", async () => {
    expect((await li(BIG)).status).toBe(413);
    expect(h.reads).toBe(0);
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

  it("limit requests with 429 and Retry-After", async () => {
    let last = await ya("cccccccccccccccccccccccccccccccccccccccccccccccc");
    for (let i = 0; i < 600; i++) last = await ya("cccccccccccccccccccccccccccccccccccccccccccccccc");
    expect(last.status).toBe(429);
    expect(last.headers.get("Retry-After")).toBe("60");
    for (let i = 0; i <= 600; i++) last = await li("{}", "10.9.9.9");
    expect(last.status).toBe(429);
    expect(last.headers.get("Retry-After")).toBe("60");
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

  it("stop auditing refusals after a bounded number", async () => {
    h.integration = { id: "i", organization_id: "org-audit", webhook_secret_encrypted: "enc" };
    for (let i = 0; i < 30; i++) await li();
    expect(h.audits).toBe(10);
  });
});
