/**
 * Against a real Postgres: two simultaneous resends of a stored notice whose
 * emission failed create one `event_log` row, and a later one creates none.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { emitResentNotice } from "@/lib/webhooks/emit-once";
import { pgComoSupabase } from "../pg-como-supabase";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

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
const admin = pgComoSupabase(pool) as unknown as SupabaseClient;
const org = randomUUID();
const externalId = "order/created:6001:1";

beforeAll(async () => {
  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name)
     values ($1, $2, 'Emit once', 'Emit once')`,
    [org, `emit-once-${org.slice(0, 8)}`],
  );
  await pool.query(
    `insert into public.webhook_events_log
       (organization_id, provider, event_type, external_id, raw_body, status, attempts)
     values ($1, 'nuvemshop', 'order/created', $2, '{}', 'received', 1)`,
    [org, externalId],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("emitResentNotice on Postgres", () => {
  it("emits one event for simultaneous and later resends", async () => {
    const resend = () =>
      emitResentNotice(
        admin,
        {
          organizationId: org,
          provider: "nuvemshop",
          externalId,
          eventType: "nuvemshop.order_created",
          refetches: true,
        },
        () =>
          admin.rpc("emit_event", {
            p_event_type: "nuvemshop.order_created",
            p_entity_kind: "nuvemshop_webhook",
            p_entity_id: null,
            p_payload: {},
            p_metadata: { external_id: externalId },
            p_organization_id: org,
          }),
      );

    const first = await Promise.all([resend(), resend()]);
    expect(first).toContain("emitted");
    expect(first.filter((o) => o === "emitted")).toHaveLength(1);
    expect(await resend()).toBe("done");

    // Emitted but never marked: the event_log check holds on the real JSON column.
    await pool.query(
      `update public.webhook_events_log set status = 'received', processed_at = null
        where organization_id = $1`,
      [org],
    );
    expect(await resend()).toBe("done");

    const { rows } = await pool.query(
      "select count(*)::int as n from public.event_log where organization_id = $1 and event_type = $2",
      [org, "nuvemshop.order_created"],
    );
    expect(rows[0].n).toBe(1);

    // Once the consumer has handled it, the same notice may be a new change.
    await pool.query("update public.event_log set status = 'done' where organization_id = $1", [org]);
    expect(await resend()).toBe("emitted");
  });
});
