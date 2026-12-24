/**
 * End to end against a real Postgres: a Yampi delivery whose emission fails is
 * answered 200, the periodic replay emits it, and the order appears exactly once.
 * The notice keeps its body until the event ends (migration 9851).
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { pgComoSupabase } from "../pg-como-supabase";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => admin }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => true) }));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: vi.fn(async () => "s3cret") }));

import { GET as cron } from "@/app/api/v1/cron/webhook-replay/route";
import { POST } from "@/app/api/v1/webhooks/yampi/[token]/route";
import { processYampiEvent } from "@/workers/yampi-order-worker";

if (!process.env.TEST_DB_CONTAINER) {
  throw new Error("TEST_DB_CONTAINER not set: run through `pnpm test:db` (scripts/test-db.sh)");
}

const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 4,
});
const admin = pgComoSupabase(pool) as never;
const org = randomUUID();
const token = randomBytes(24).toString("hex");

const count = async (table: string) =>
  (await pool.query(`select count(*)::int as n from public.${table} where organization_id = $1`, [org]))
    .rows[0].n as number;
const notice = async () =>
  (
    await pool.query(
      "select status, raw_body is not null as has_body from public.webhook_events_log where organization_id = $1",
      [org],
    )
  ).rows[0];

beforeAll(async () => {
  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name)
     values ($1, $2, 'Replay', 'Replay')`,
    [org, `replay-${org.slice(0, 8)}`],
  );
  await pool.query(
    `insert into public.tenant_integrations
       (organization_id, provider, status, webhook_path_token, webhook_secret_encrypted,
        oauth_access_token_encrypted)
     values ($1, 'yampi', 'healthy', $2, '\\x00', '\\x00')`,
    [org, token],
  );
  await pool.query(
    `create or replace function public.fn_fail_9851() returns trigger language plpgsql as $$
     begin
       if new.organization_id = '${org}'::uuid then raise exception 'forced'; end if;
       return new;
     end $$`,
  );
  await pool.query(
    `create trigger trg_fail_9851 before insert on public.event_log
     for each row execute function public.fn_fail_9851()`,
  );
});

afterAll(async () => {
  await pool.query("drop trigger if exists trg_fail_9851 on public.event_log");
  await pool.query("drop function if exists public.fn_fail_9851()");
  await pool.end();
});

describe("store order replay", () => {
  it("brings the order in exactly once after a failed emission", async () => {
    const body = JSON.stringify({
      event: "order.created",
      merchant: { id: 1, alias: "shop" },
      resource: { id: 5001, number: "1005001", value_total: 159.9 },
    });
    const post = () =>
      POST(
        new NextRequest(`https://crm.example.com/api/v1/webhooks/yampi/${token}`, {
          method: "POST",
          headers: { "x-yampi-hmac-sha256": createHmac("sha256", "s3cret").update(body).digest("base64") },
          body,
        }),
        { params: Promise.resolve({ token }) },
      );

    expect((await post()).status).toBe(200);
    expect(await count("event_log")).toBe(0);

    await pool.query("drop trigger trg_fail_9851 on public.event_log");
    // The real cron route, idle-floor gate included, on a notice older than the wait.
    await pool.query(
      "update public.webhook_events_log set received_at = now() - interval '5 minutes' where organization_id = $1",
      [org],
    );
    const tick = () => cron(new NextRequest("https://crm.example.com/api/v1/cron/webhook-replay"));
    await Promise.all([tick(), tick()]);
    expect((await post()).status).toBe(200);
    expect(await count("event_log")).toBe(1);
    expect(await notice()).toEqual({ status: "received", has_body: true });

    const { rows } = await pool.query("select * from public.event_log where organization_id = $1", [org]);
    const result = await processYampiEvent(rows[0] as EventRow);
    expect(result.status).toBe("ok");
    expect(await count("orders")).toBe(1);

    await pool.query("update public.event_log set status = 'done' where organization_id = $1", [org]);
    expect(await notice()).toEqual({ status: "processed", has_body: true });
    await tick();
    expect(await count("event_log")).toBe(1);
    expect(await count("orders")).toBe(1);
  });

  it("closes the notice by entity_id, whatever the payload says", async () => {
    const notice9 = (
      await pool.query(
        `insert into public.webhook_events_log
           (organization_id, provider, http_method, headers, raw_body, payload_parsed,
            valid_signature, event_type, external_id, status, attempts)
         values ($1, 'yampi', 'POST', '{}', '{}', '{}', true, 'order.created', 'bad-uuid', 'received', 1)
         returning id`,
        [org],
      )
    ).rows[0].id as string;
    const event = (
      await pool.query(
        `insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
         values ($1, 'yampi.order_created', 'yampi_webhook', $2, '{"webhook_event_id":"x"}')
         returning id`,
        [org, notice9],
      )
    ).rows[0].id as string;
    await pool.query("update public.event_log set status = 'done' where id = $1", [event]);
    const { rows } = await pool.query("select status from public.webhook_events_log where id = $1", [notice9]);
    expect(rows[0].status).toBe("processed");
  });

  it("reads the replay queue through its partial index", async () => {
    await pool.query(
      `insert into public.webhook_events_log
         (organization_id, provider, http_method, headers, valid_signature, event_type, external_id,
          status, attempts, received_at)
       select $1, 'yampi', 'POST', '{}', true, 'order.created', 'bulk-' || g, 'processed', 1,
              now() - (g || ' seconds')::interval
         from generate_series(1, 20000) g`,
      [org],
    );
    await pool.query("analyze public.webhook_events_log");
    const plan = async (sql: string) =>
      (await pool.query(`explain ${sql}`)).rows.map((r) => r["QUERY PLAN"] as string).join("\n");
    const signal = await plan(
      `select exists (select 1 from public.webhook_events_log
        where status = 'received' and valid_signature and attempts >= 1 and error_message is null
          and provider in ('yampi', 'loja_integrada', 'nuvemshop'))`,
    );
    const replay = await plan(
      `select id from public.webhook_events_log
        where provider in ('yampi', 'loja_integrada', 'nuvemshop') and status = 'received'
          and valid_signature and attempts >= 1 and error_message is null
          and received_at >= now() - interval '7 days' and received_at < now() - interval '2 minutes'
        order by received_at limit 50`,
    );
    console.info(`${signal}\n---\n${replay}`);
    expect(signal).toContain("idx_webhook_events_log_store_replay");
    expect(replay).toContain("idx_webhook_events_log_store_replay");
  });
});
