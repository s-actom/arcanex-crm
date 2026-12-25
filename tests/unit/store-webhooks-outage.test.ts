// @vitest-environment node
/**
 * A store order is never lost to a database outage: the receiver answers 500, and
 * the resend of a stored notice without an event emits it exactly once.
 */
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  db: {} as Record<string, Array<Record<string, unknown>>>,
  failRead: null as string | null,
  failEmit: false,
  secret: "store-secret-0001",
}));

vi.mock("@/lib/instalacao/porta-de-modulo", () => import("@/tests/helpers/module-door-readable"));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => true) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: vi.fn(async () => h.secret) }));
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
      await new Promise((r) => setTimeout(r, 5));
      if (h.failEmit) return { data: null, error: { message: "db down" } };
      h.db.event_log!.push({
        payload: args.p_payload,
        organization_id: args.p_organization_id,
        event_type: args.p_event_type,
        entity_id: args.p_entity_id,
        metadata: args.p_metadata,
        status: "pending",
        consumed_by: [],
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
        return { data: found.map((r) => ({ ...r })), error: null };
      };
      const one = async () => {
        const r = run();
        return { data: r.data?.[0] ?? null, error: r.error };
      };
      const q = {
        select: () => q,
        limit: () => q,
        eq: (c: string, v: unknown) => (filters.push([c, v]), q),
        update: (p: Row) => ((patch = p), q),
        in: () => q,
        is: (c: string, v: unknown) => (filters.push([c, v ?? undefined]), q),
        gte: () => q,
        lt: () => q,
        order: () => q,
        not: () => q,
        insert: (row: Row) => {
          // One partial unique index per platform, on the notice's external id.
          const dup =
            table === "webhook_events_log" &&
            rows.some(
              (r) =>
                r.provider === row.provider &&
                r.organization_id === row.organization_id &&
                r.external_id === row.external_id,
            );
          if (dup) inserted = { data: null, error: { code: "23505" } };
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

import { POST as lojaIntegrada } from "@/app/api/v1/webhooks/loja-integrada/[event]/route";
import { POST as nuvemshop } from "@/app/api/v1/webhooks/nuvemshop/[event]/route";
import { POST as yampi } from "@/app/api/v1/webhooks/yampi/[token]/route";
import { MAX_ATTEMPTS, replayStoreNotices } from "@/lib/webhooks/replay-store-notices";

const TOKEN = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4";

const sign = (body: string, encoding: "base64" | "hex") =>
  createHmac("sha256", h.secret).update(body, "utf8").digest(encoding);

const lojaPost = (body: string) =>
  lojaIntegrada(
    new NextRequest("https://crm.example.com/api/v1/webhooks/loja-integrada/pedido-atualizado", {
      method: "POST",
      headers: { "x-loja-integrada-loja": "12345", "x-loja-integrada-token": h.secret },
      body,
    }),
    { params: Promise.resolve({ event: "pedido-atualizado" }) },
  );

const stores = [
  {
    name: "yampi",
    // Stored notice: 200 even without the event, the replay brings it in.
    onFailure: 200,
    together: [200, 200],
    post: () => {
      const body = JSON.stringify({ event: "order.created", resource: { id: 5001 } });
      return yampi(
        new NextRequest(`https://crm.example.com/api/v1/webhooks/yampi/${TOKEN}`, {
          method: "POST",
          headers: { "x-yampi-hmac-sha256": sign(body, "base64") },
          body,
        }),
        { params: Promise.resolve({ token: TOKEN }) },
      );
    },
  },
  {
    name: "nuvemshop",
    onFailure: 500,
    together: [200, 503],
    post: () => {
      const body = JSON.stringify({ store_id: 77, event: "order/created", id: 9 });
      return nuvemshop(
        new NextRequest("https://crm.example.com/api/v1/webhooks/nuvemshop/order-created", {
          method: "POST",
          headers: { "x-linkedstore-hmac-sha256": sign(body, "hex") },
          body,
        }),
        { params: Promise.resolve({ event: "order-created" }) },
      );
    },
  },
  {
    name: "loja integrada",
    onFailure: 200,
    together: [200, 200],
    post: () => lojaPost('{"id":9001,"situacao":{"codigo":"aguardando_pagamento"}}'),
  },
];

beforeEach(() => {
  h.failRead = null;
  h.failEmit = false;
  h.db = {
    tenant_integrations: [
      {
        id: "int-y",
        organization_id: "org-1",
        provider: "yampi",
        status: "healthy",
        webhook_path_token: TOKEN,
        webhook_secret_encrypted: "enc",
      },
      {
        id: "int-n",
        organization_id: "org-1",
        provider: "nuvemshop",
        store_metadata: { store_id: "77" },
        webhook_secret_encrypted: "enc",
      },
      {
        id: "int-l",
        organization_id: "org-1",
        provider: "loja_integrada",
        store_metadata: { store_id: "12345" },
        webhook_secret_encrypted: "enc",
      },
    ],
    webhook_events_log: [],
    event_log: [],
  };
});

describe.each(stores)("$name receiver under a database outage", ({ post, onFailure, together }) => {
  it("answers 500 when the integration cannot be read", async () => {
    h.failRead = "tenant_integrations";
    expect((await post()).status).toBe(500);
  });

  it("keeps a notice whose emission failed, and the resend emits once", async () => {
    h.failEmit = true;
    expect((await post()).status).toBe(onFailure);
    expect(h.db.event_log).toHaveLength(0);

    h.failEmit = false;
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect(h.db.event_log).toHaveLength(1);
    expect(h.db.webhook_events_log).toHaveLength(1);
  });

  it("acknowledges an ordinary resend without a second event", async () => {
    await post();
    const again = await post();
    expect(await again.json()).toEqual({ data: { accepted: true, idempotent: true } });
    expect(h.db.event_log).toHaveLength(1);
  });

  it("emits once when two resends arrive together", async () => {
    h.failEmit = true;
    await post();
    h.failEmit = false;
    const answers = await Promise.all([post(), post()]);
    expect(answers.map((r) => r.status).sort()).toEqual(together);
    expect(h.db.event_log).toHaveLength(1);
  });

  it("asks a resend to wait while the first delivery is still emitting", async () => {
    const answers = await Promise.all([post(), post()]);
    expect(answers.map((r) => r.status).sort()).toEqual(together);
    expect(h.db.event_log).toHaveLength(1);
  });

  it("takes over a claim left behind by a process that died", async () => {
    h.failEmit = true;
    await post();
    h.failEmit = false;
    h.db.webhook_events_log![0]!.processed_at = new Date(Date.now() - 120_000).toISOString();
    expect((await post()).status).toBe(200);
    expect(h.db.event_log).toHaveLength(1);
  });

  it("does not emit again when the event exists but the notice was never marked", async () => {
    await post();
    Object.assign(h.db.webhook_events_log![0]!, { status: "received", processed_at: null });
    expect((await post()).status).toBe(200);
    expect(h.db.event_log).toHaveLength(1);
  });

  it("when the stored notice cannot be read back, asks again only where resends exist", async () => {
    await post();
    h.failRead = "webhook_events_log";
    expect((await post()).status).toBe(onFailure);
  });

  it("is emitted once by the replay after a failed emission", async () => {
    h.failEmit = true;
    await post();
    h.failEmit = false;
    Object.assign(h.db.webhook_events_log![0]!, { error_message: undefined, valid_signature: true });
    const admin = fakeAdmin() as never;
    expect(await replayStoreNotices(admin, new Date())).toMatchObject({ processadas: 1 });
    await replayStoreNotices(admin, new Date());
    expect(h.db.event_log).toHaveLength(1);
  });

  it("is closed as dead with one Central notice after the last attempt", async () => {
    h.failEmit = true;
    await post();
    Object.assign(h.db.webhook_events_log![0]!, { error_message: undefined, attempts: MAX_ATTEMPTS });
    await replayStoreNotices(fakeAdmin() as never, new Date());
    expect(h.db.webhook_events_log![0]!.status).toBe("dead");
    expect(h.db.agent_inbox_items).toHaveLength(1);
  });

  it("does not let a delivery that lost its claim overwrite a later one", async () => {
    h.failEmit = true;
    const first = post();
    await new Promise((r) => setTimeout(r, 1));
    h.db.webhook_events_log![0]!.attempts = 9;
    const claimedAt = h.db.webhook_events_log![0]!.processed_at;
    await first;
    expect(h.db.webhook_events_log![0]!.processed_at).toBe(claimedAt);
  });
});

it.each([null, "\\x"])("nuvemshop: a store without a secret (%s) is refused, not a server fault", async (secret) => {
  Object.assign(h.db.tenant_integrations!.find((i) => i.provider === "nuvemshop")!, { webhook_secret_encrypted: secret });
  expect((await stores[1]!.post()).status).toBe(401);
  expect(h.db.webhook_events_log).toHaveLength(0);
});

describe("nuvemshop: a repeated notice may be a new change", () => {
  const post = () => stores[1]!.post();

  it("joins two identical notices while the first event is untouched", async () => {
    await post();
    expect((await post()).status).toBe(200);
    expect(h.db.event_log).toHaveLength(1);
  });

  it.each([
    ["processing", []],
    ["done", ["nuvemshop-order.v1"]],
    ["dead", []],
    ["pending", ["nuvemshop-order.v1"]],
  ])("emits again once the earlier event is %s (consumed by %j)", async (status, consumed) => {
    await post();
    Object.assign(h.db.event_log![0]!, { status, consumed_by: consumed });
    expect(await (await post()).json()).toEqual({ data: { accepted: true } });
    expect(h.db.event_log).toHaveLength(2);
  });

  it("emits for a notice stored before the claim existed", async () => {
    h.db.webhook_events_log!.push({
      id: "old",
      organization_id: "org-1",
      provider: "nuvemshop",
      external_id: "order/created:77:9",
      status: "received",
      attempts: 0,
    });
    expect((await post()).status).toBe(200);
    expect(h.db.event_log).toHaveLength(1);
  });
});

it("loja integrada: a changed order is a new notice, and the replay keeps the order id clean", async () => {
  await lojaPost('{"id":9001,"situacao":{"codigo":"aguardando_pagamento"}}');
  h.failEmit = true;
  await lojaPost('{"id":9001,"situacao":{"codigo":"pedido_pago"}}');
  h.failEmit = false;
  Object.assign(h.db.webhook_events_log![1]!, { error_message: undefined, valid_signature: true });
  await replayStoreNotices(fakeAdmin() as never, new Date());

  expect(h.db.webhook_events_log).toHaveLength(2);
  expect(h.db.event_log!.map((e) => (e.payload as Row).pedido_id)).toEqual(["9001", "9001"]);
});

it("loja integrada answers 500 on either outage and emits on the resend", async () => {
  const post = () =>
    lojaIntegrada(
      new NextRequest("https://crm.example.com/api/v1/webhooks/loja-integrada/pedido-criado", {
        method: "POST",
        headers: { "x-loja-integrada-loja": "12345", "x-loja-integrada-token": h.secret },
        body: '{"id":9001}',
      }),
      { params: Promise.resolve({ event: "pedido-criado" }) },
    );
  h.failRead = "tenant_integrations";
  expect((await post()).status).toBe(500);
  h.failRead = null;
  h.failEmit = true;
  expect((await post()).status).toBe(200);
  h.failEmit = false;
  Object.assign(h.db.webhook_events_log![0]!, { error_message: undefined, valid_signature: true });
  await replayStoreNotices(fakeAdmin() as never, new Date());
  await replayStoreNotices(fakeAdmin() as never, new Date());
  expect(h.db.event_log).toHaveLength(1);
});
