// @vitest-environment node
/** A privacy request from Nuvemshop is not lost to a database outage. */
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  db: {} as Record<string, Array<Record<string, unknown>>>,
  failRead: null as string | null,
  failEmit: false,
  secret: "store-secret-0001",
  signWith: "store-secret-0001",
}));

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/lgpd/repository", () => ({
  findContactByExternalId: vi.fn(async () => null),
  createLgpdRequest: vi.fn(async (input: { organizationId: string; receivedAt: Date; payload: Row }) => {
    const rows = (h.db.lgpd_requests ??= []);
    const row = {
      id: `req-${rows.length + 1}`,
      organization_id: input.organizationId,
      due_at: "2027-01-30",
      received_at: input.receivedAt.toISOString(),
      request_payload: input.payload,
    };
    rows.push(row);
    return { id: row.id, due_at: row.due_at };
  }),
}));
vi.mock("@/app/api/v1/webhooks/nuvemshop/pedido-derivado", () => ({
  abrirPedidosDerivados: vi.fn(async () => []),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => fakeAdmin() }));

function column(row: Row, col: string): unknown {
  const [name, key] = col.split("->>");
  return key ? (row[name!] as Row | undefined)?.[key] : row[col];
}

function fakeAdmin() {
  return {
    rpc: async (fn: string, args: Row) => {
      if (fn === "fn_decrypt_oauth") return { data: h.secret, error: null };
      if (fn !== "emit_event") return { data: null, error: null };
      if (h.failEmit) return { data: null, error: { message: "db down" } };
      h.db.event_log!.push({
        organization_id: args.p_organization_id,
        event_type: args.p_event_type,
        entity_id: args.p_entity_id,
      });
      return { data: "evt", error: null };
    },
    from(table: string) {
      const rows = (h.db[table] ??= []);
      const filters: Array<[string, unknown]> = [];
      let patch: Row | null = null;
      let inserted: { data: Row | null; error: Row | null } | null = null;
      const run = () => {
        if (inserted) return { data: inserted.data ? [inserted.data] : null, error: inserted.error };
        if (h.failRead === table && !patch) return { data: null, error: { message: "db down" } };
        const found = rows.filter((r) => filters.every(([c, v]) => column(r, c) === v));
        if (patch) for (const r of found) Object.assign(r, patch);
        return { data: found.map((r) => ({ ...r })), count: found.length, error: null };
      };
      const one = async () => {
        const r = run();
        return { data: r.data?.[0] ?? null, error: r.error };
      };
      const q = {
        select: () => q,
        limit: () => q,
        order: () => q,
        or: () => q,
        eq: (c: string, v: unknown) => (filters.push([c, v]), q),
        update: (p: Row) => ((patch = p), q),
        insert: (row: Row) => {
          if (rows.some((r) => r.external_id === row.external_id))
            inserted = { data: null, error: { code: "23505" } };
          else {
            const saved = { id: `${table}-${rows.length + 1}`, ...row };
            rows.push(saved);
            inserted = { data: saved, error: null };
          }
          return q;
        },
        maybeSingle: one,
        single: one,
        then: (resolve: (v: unknown) => void) => resolve(run()),
      };
      return q;
    },
  };
}

import { audit } from "@/lib/audit";
import { POST as dataRequest } from "@/app/api/v1/webhooks/nuvemshop/customer-data-request/route";
import { POST as customerRedact } from "@/app/api/v1/webhooks/nuvemshop/customer-redact/route";
import { POST as storeRedact } from "@/app/api/v1/webhooks/nuvemshop/store-redact/route";

const send = (route: (req: NextRequest) => Promise<Response>) => () => {
  const body = JSON.stringify({ store_id: 77, customer: { id: 9 } });
  return route(
    new NextRequest("https://crm.example.com/api/v1/webhooks/nuvemshop/lgpd", {
      method: "POST",
      headers: {
        "x-linkedstore-hmac-sha256": createHmac("sha256", h.signWith).update(body).digest("hex"),
      },
      body,
    }),
  );
};

beforeEach(() => {
  h.failRead = null;
  h.failEmit = false;
  h.db = {
    tenant_integrations: [
      {
        id: "int-n",
        organization_id: crypto.randomUUID(),
        provider: "nuvemshop",
        store_metadata: { store_id: "77" },
        webhook_secret_encrypted: "enc",
      },
    ],
    webhook_events_log: [],
    event_log: [],
    lgpd_requests: [],
    orders: [],
  };
});

describe.each([
  ["customer/data_request", send(dataRequest)],
  ["customer/redact", send(customerRedact)],
  ["store/redact", send(storeRedact)],
])("%s when the integration cannot be read", (_name, post) => {
  it("answers 500", async () => {
    h.failRead = "tenant_integrations";
    expect((await post()).status).toBe(500);
  });
});

describe.each([
  ["customer/data_request", send(dataRequest)],
  ["customer/redact", send(customerRedact)],
  ["store/redact", send(storeRedact)],
])("%s that cannot be verified", (_name, post) => {
  it.each([null, "\\x"])("without a secret (%s) is refused, not a server fault, and audited up to a limit", async (secret) => {
    h.db.tenant_integrations![0]!.webhook_secret_encrypted = secret;
    vi.mocked(audit).mockClear();
    for (let i = 0; i < 15; i++) expect((await post()).status).toBe(401);
    expect(vi.mocked(audit).mock.calls.length).toBeGreaterThan(0);
    expect(vi.mocked(audit).mock.calls.length).toBeLessThan(15);
    expect(h.db.lgpd_requests).toHaveLength(0);
  });

  it("with a wrong signature is audited up to a limit", async () => {
    const right = h.secret;
    vi.mocked(audit).mockClear();
    for (let i = 0; i < 15; i++) {
      h.signWith = "another";
      expect((await post()).status).toBe(401);
    }
    h.signWith = right;
    expect(vi.mocked(audit).mock.calls.length).toBeGreaterThan(0);
    expect(vi.mocked(audit).mock.calls.length).toBeLessThan(15);
  });
});

describe.each([
  ["customer/redact", send(customerRedact)],
  ["store/redact", send(storeRedact)],
])("%s when emit_event fails", (_name, post) => {
  it("answers 500, then the resend signals the same request once", async () => {
    h.failEmit = true;
    expect((await post()).status).toBe(500);

    h.failEmit = false;
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect(h.db.lgpd_requests).toHaveLength(1);
    expect(h.db.event_log).toHaveLength(1);
    expect(h.db.event_log![0]!.entity_id).toBe("req-1");
  });

  it("answers 500 again while the earlier request cannot be looked up", async () => {
    h.failEmit = true;
    await post();
    h.failEmit = false;
    h.failRead = "lgpd_requests";
    expect((await post()).status).toBe(500);
    h.failRead = null;
    expect((await post()).status).toBe(200);
    expect(h.db.lgpd_requests).toHaveLength(1);
  });
});

describe("customer/redact cycles that did not fail cleanly", () => {
  const post = send(customerRedact);
  const age = (ms: number) => new Date(Date.now() - ms).toISOString();

  it("reuses the request of a cycle that died before signalling", async () => {
    h.failEmit = true;
    await post();
    h.failEmit = false;
    Object.assign(h.db.webhook_events_log![0]!, { status: "received", received_at: age(600_000) });
    expect((await post()).status).toBe(200);
    expect(h.db.lgpd_requests).toHaveLength(1);
    expect(h.db.event_log).toHaveLength(1);
  });

  it.each([
    ["customer/data_request", send(dataRequest), 0],
    ["customer/redact", send(customerRedact), 1],
    ["store/redact", send(storeRedact), 1],
  ])("%s: a line that never closed gets no second request or signal", async (_n, deliver, signals) => {
    expect((await deliver()).status).toBe(200);
    Object.assign(h.db.webhook_events_log![0]!, { status: "received", received_at: age(600_000) });
    expect((await deliver()).status).toBe(200);
    expect(h.db.lgpd_requests).toHaveLength(1);
    expect(h.db.event_log).toHaveLength(signals);
    expect(h.db.webhook_events_log![0]!.status).toBe("processed");
  });

  it("does not take the request of an earlier notice for the one that failed", async () => {
    await post();
    h.db.lgpd_requests![0]!.received_at = age(100 * 60 * 60 * 1000);
    Object.assign(h.db.webhook_events_log![0]!, { status: "error" });
    expect((await post()).status).toBe(200);
    expect(h.db.lgpd_requests).toHaveLength(2);
  });

  it("opens a new request for a new notice after the redelivery window", async () => {
    await post();
    h.db.event_log = [];
    Object.assign(h.db.webhook_events_log![0]!, { processed_at: age(100 * 60 * 60 * 1000) });
    expect((await post()).status).toBe(200);
    expect(h.db.lgpd_requests).toHaveLength(2);
  });
});
