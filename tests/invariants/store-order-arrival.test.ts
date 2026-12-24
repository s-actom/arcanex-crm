/**
 * Every arrival order of the Yampi "created" and "paid" notices, through the real
 * receiver, replay task and worker, against a real Postgres: a customer who paid
 * never gets the pending-payment trigger afterwards, nor a second confirmation.
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { pgComoSupabase } from "../pg-como-supabase";
import { meetPgSupabase } from "../support/meet-pg-supabase";

const h = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.client }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => true) }));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: vi.fn(async () => "s3cret") }));

import { POST } from "@/app/api/v1/webhooks/yampi/[token]/route";
import { replayStoreNotices } from "@/lib/webhooks/replay-store-notices";
import { processYampiEvent } from "@/workers/yampi-order-worker";

if (!process.env.TEST_DB_CONTAINER) {
  throw new Error("TEST_DB_CONTAINER not set: run through `pnpm test:db` (scripts/test-db.sh)");
}

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
const receiver = pgComoSupabase(pool) as never;
const worker = meetPgSupabase(pool);
const org = randomUUID();
const token = randomBytes(24).toString("hex");

/**
 * c: "created" (PIX pending). p: "paid". u: status update to paid. a: "created"
 * already paid. x: status update to cancelled. Upper case C: the emission fails,
 * and the replay task brings it in after the others.
 */
const NOTICES: Record<string, [string, string]> = {
  c: ["order.created", "waiting_payment"],
  a: ["order.created", "paid"],
  p: ["order.paid", "paid"],
  u: ["order.status.updated", "paid"],
  x: ["order.status.updated", "cancelled"],
  r: ["order.status.updated", "refunded"],
};

async function deliver(kind: string, orderId: number) {
  const [event, status] = NOTICES[kind.toLowerCase()]!;
  const body = JSON.stringify({
    event,
    merchant: { id: 1, alias: "shop" },
    resource: {
      id: orderId,
      number: String(orderId),
      value_total: 100,
      status: { data: { alias: status } },
      customer: {
        data: {
          id: 7,
          name: "Arrival Customer",
          email: "arrival.customer@example.com",
          phone: { full_number: "5511977776666" },
        },
      },
      transactions: {
        data: [{ payment: { data: { alias: "pix", name: "Pix" } }, metadata: { data: { pix_code: "0002" } } }],
      },
    },
  });
  h.client = receiver;
  const fails = kind !== kind.toLowerCase();
  if (fails) await pool.query("alter table public.event_log enable trigger trg_fail_arrival");
  const res = await POST(
    new NextRequest(`https://crm.example.com/api/v1/webhooks/yampi/${token}`, {
      method: "POST",
      headers: { "x-yampi-hmac-sha256": createHmac("sha256", "s3cret").update(body).digest("base64") },
      body,
    }),
    { params: Promise.resolve({ token }) },
  );
  if (fails) await pool.query("alter table public.event_log disable trigger trg_fail_arrival");
  expect(res.status).toBe(200);
}

/** The drain: every unfinished store event, oldest first, handled twice (a retry). */
async function drain() {
  h.client = worker.client;
  const { rows } = await pool.query(
    `select * from public.event_log where organization_id = $1 and entity_kind = 'yampi_webhook'
       and status = 'pending' order by created_at`,
    [org],
  );
  for (const row of rows) {
    expect((await processYampiEvent(row as EventRow)).status).toBe("ok");
    expect((await processYampiEvent(row as EventRow)).status).toBe("ok");
    await pool.query("update public.event_log set status = 'done' where id = $1", [row.id]);
  }
}

async function triggers(orderId: number) {
  const { rows } = await pool.query(
    `select event_type, (payload->>'is_pix_pending')::boolean as pix from public.event_log
      where organization_id = $1 and event_type in ('order.created', 'order.paid')
        and payload->>'order_id' = $2 order by created_at`,
    [org, String(orderId)],
  );
  return rows.map((r) => `${r.event_type}${r.event_type === "order.created" && r.pix ? "+pix" : ""}`);
}

beforeAll(async () => {
  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name)
     values ($1, $2, 'Arrival', 'Arrival')`,
    [org, `arrival-${org.slice(0, 8)}`],
  );
  await pool.query(
    `insert into public.tenant_integrations
       (organization_id, provider, status, webhook_path_token, webhook_secret_encrypted,
        oauth_access_token_encrypted)
     values ($1, 'yampi', 'healthy', $2, '\\x00', '\\x00')`,
    [org, token],
  );
  await pool.query(
    `create or replace function public.fn_fail_arrival() returns trigger language plpgsql as $$
     begin
       if new.organization_id = '${org}'::uuid then raise exception 'forced'; end if;
       return new;
     end $$`,
  );
  await pool.query(
    `create trigger trg_fail_arrival before insert on public.event_log
     for each row execute function public.fn_fail_arrival()`,
  );
  await pool.query("alter table public.event_log disable trigger trg_fail_arrival");
});

afterAll(async () => {
  await pool.query("drop trigger if exists trg_fail_arrival on public.event_log");
  await pool.query("drop function if exists public.fn_fail_arrival()");
  await pool.end();
});

const NORMAL = ["order.created+pix", "order.paid"];
const PAID_ONLY = ["order.paid"];

describe("arrival order of the Yampi notices", () => {
  it.each([
    ["cp", NORMAL],
    ["ccp", NORMAL],
    ["cpp", NORMAL],
    ["cpcp", NORMAL],
    ["cup", NORMAL],
    ["pc", PAID_ONLY],
    ["ppc", PAID_ONLY],
    ["pcc", PAID_ONLY],
    ["puc", PAID_ONLY],
    ["Cp", PAID_ONLY],
    ["Cpp", PAID_ONLY],
    ["ap", ["order.created", "order.paid"]],
    ["pa", PAID_ONLY],
    ["xc", []],
    // Paid after the cancellation: the customer is still told the payment arrived.
    ["xp", PAID_ONLY],
    // Paid before it and only replayed now: stale.
    ["Px", []],
    ["rp", []],
    ["Cx", []],
  ])("%s", async (sequence, expected) => {
    const orderId = 900_000 + Math.floor(Math.random() * 90_000);
    for (const kind of sequence) {
      await deliver(kind, orderId);
      await drain();
    }
    if (/[A-Z]/.test(sequence)) {
      h.client = receiver;
      await replayStoreNotices(receiver, new Date(Date.now() + 5 * 60 * 1000));
      await drain();
    }
    expect(await triggers(orderId)).toEqual(expected);
  });

  it.each([
    ["p", PAID_ONLY],
    ["a", ["order.created", "order.paid"]],
  ])("a retry after a crash between storing and emitting still emits (%s)", async (kind, expected) => {
    const orderId = 800_000 + Math.floor(Math.random() * 90_000);
    await pool.query(
      `insert into public.orders (organization_id, external_provider, external_id, status, total_cents, currency, ordered_at)
       values ($1, 'yampi', $2, 'paid', 10000, 'BRL', now())`,
      [org, String(orderId)],
    );
    await deliver(kind, orderId);
    await drain();
    expect(await triggers(orderId)).toEqual(expected);
  });

  it("gives a second company its turn in the same round, whatever the backlog of the first", async () => {
    const other = randomUUID();
    await pool.query(
      `insert into public.organizations (id, slug, legal_name, display_name)
       values ($1, $2, 'Other', 'Other')`,
      [other, `other-${other.slice(0, 8)}`],
    );
    const backlog = (owner: string, prefix: string, n: number, age: string) =>
      pool.query(
        `insert into public.webhook_events_log
           (organization_id, provider, http_method, headers, payload_parsed, valid_signature,
            event_type, external_id, status, attempts, received_at)
         select $1, 'yampi', 'POST', '{}', '{}', true, 'order.created', $2 || g, 'received', 1,
                now() - interval '${age}'
           from generate_series(1, ${n}) g`,
        [owner, prefix],
      );
    await backlog(org, "busy-", 120, "1 hour");
    await backlog(other, "quiet-", 1, "10 minutes");
    await replayStoreNotices(receiver, new Date());
    const { rows } = await pool.query(
      `select organization_id, count(*)::int as n from public.event_log
        where metadata->>'external_id' like any (array['busy-%', 'quiet-%']) group by 1`,
    );
    const emitted = Object.fromEntries(rows.map((r) => [r.organization_id, r.n]));
    expect(emitted).toEqual({ [org]: 120, [other]: 1 });
  });

  it("answers the trigger lookup through its index", async () => {
    await pool.query("set enable_seqscan = off");
    const plan = (
      await pool.query(
        `explain select id from public.event_log where organization_id = '${org}'
           and event_type = 'order.paid' and payload->>'order_id' = '1'
           and payload->>'provider' = 'yampi' limit 1`,
      )
    ).rows.map((r) => r["QUERY PLAN"] as string).join("\n");
    console.info(plan);
    expect(plan).toContain("idx_event_log_order_trigger");
  });
});
