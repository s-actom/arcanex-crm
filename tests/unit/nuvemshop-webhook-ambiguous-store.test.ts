// @vitest-environment node
/** A store lookup that matches more than one organization is refused, never guessed. */
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, audit: vi.fn(), inserted: [] as unknown[] }));

vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/nuvemshop/config", async (original) => ({
  ...(await original<object>()),
  getConfig: () => ({ clientSecret: "app-secret" }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async () => ({ data: "app-secret", error: null }),
    from: () => {
      const q: Record<string, unknown> = {};
      let max = Infinity;
      for (const m of ["select", "eq", "order", "is", "in"]) q[m] = () => q;
      q.limit = (n: number) => ((max = n), q);
      q.insert = (row: unknown) => (h.inserted.push(row), q);
      q.maybeSingle = q.single = async () =>
        Math.min(h.rows.length, max) > 1
          ? { data: null, error: { code: "PGRST116", message: "multiple rows" } }
          : { data: h.rows[0] ?? null, error: null };
      q.then = (ok: (r: unknown) => unknown) => ok({ data: h.rows.slice(0, max), error: null });
      return q;
    },
  }),
}));

const link = (org: string) => ({
  id: org,
  organization_id: org,
  provider: "nuvemshop",
  store_metadata: { store_id: "777001" },
  webhook_secret_encrypted: "\\x01",
});

function signed(event: string, sign = true): NextRequest {
  const body = JSON.stringify({ store_id: 777001, event, id: 1, customer: { id: 503 } });
  return new NextRequest("http://localhost/x", {
    method: "POST",
    body,
    headers: sign ? { "x-linkedstore-hmac-sha256": createHmac("sha256", "app-secret").update(body).digest("hex") } : {},
  });
}

const routes: Array<[string, (r: NextRequest) => Promise<Response>]> = [
  ["customer/redact", async (r) => (await import("@/app/api/v1/webhooks/nuvemshop/customer-redact/route")).POST(r)],
  ["customer/data_request", async (r) => (await import("@/app/api/v1/webhooks/nuvemshop/customer-data-request/route")).POST(r)],
  ["store/redact", async (r) => (await import("@/app/api/v1/webhooks/nuvemshop/store-redact/route")).POST(r)],
  [
    "order/created",
    async (r) =>
      (await import("@/app/api/v1/webhooks/nuvemshop/[event]/route")).POST(r, {
        params: Promise.resolve({ event: "order-created" }),
      }),
  ],
];

beforeEach(() => {
  h.audit.mockClear();
  h.inserted = [];
  h.rows = [link("org-a"), link("org-b")];
});

describe.each(routes)("%s with an ambiguous store", (event, post) => {
  it("answers an audited 409 and writes nothing", async () => {
    const res = await post(signed(event));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: "state_conflict", message: "store_id_in_multiple_organizations" },
    });
    expect(h.audit).toHaveBeenCalledWith({
      action: "nuvemshop.webhook_store_in_multiple_orgs",
      metadata: { store_id: "777001", event },
    });
    expect(h.inserted).toEqual([]);
  });

  it("without a signature answers 401 and audits nothing", async () => {
    expect((await post(signed(event, false))).status).toBe(401);
    expect(h.audit).not.toHaveBeenCalled();
  });
});
