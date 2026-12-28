import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadChannelKnobs } from "@/lib/agent-engine/pacing/store";

/** A number without an activation date is as old as its channel, and saving the settings declares none (9809). */
if (!process.env.TEST_DB_CONTAINER) throw new Error("rode via pnpm test:db");
const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 2,
});
const org = randomUUID();
const session = randomUUID();

beforeAll(async () => {
  await pool.query(
    `insert into organizations(id,slug,legal_name,display_name)
     values($1::uuid,$1::text,'Warm','Warm')`,
    [org],
  );
  await pool.query(
    `insert into channel_sessions(id,organization_id,provider,waha_session_name,status,webhook_secret_encrypted,created_at)
     values($1,$2,'waha','warm-test','WORKING','\\x00'::bytea, now() - interval '365 days')`,
    [session, org],
  );
});
afterAll(() => pool.end());

const age = (d: Date | null) => Math.round((Date.now() - d!.getTime()) / 86_400_000);

describe("warm-up without an activation date", () => {
  it("counts from the day the channel was created, with or without a settings row", async () => {
    expect(age((await loadChannelKnobs(pool, org, session)).numberActivatedAt)).toBe(365);
    await pool.query(`insert into channel_knobs(organization_id,channel_session_id) values($1,$2)`, [org, session]);
    const { rows } = await pool.query(`select number_activated_at from channel_knobs where organization_id = $1`, [org]);
    expect(rows[0]!.number_activated_at).toBeNull();
    expect(age((await loadChannelKnobs(pool, org, session)).numberActivatedAt)).toBe(365);
  });

  it("keeps a declared date", async () => {
    await pool.query(`update channel_knobs set number_activated_at = now() - interval '2 days' where organization_id = $1`, [org]);
    expect(age((await loadChannelKnobs(pool, org, session)).numberActivatedAt)).toBe(2);
  });
});

describe("dates written by the old column default", () => {
  it("are cleared, and a date set when the number was swapped stays", async () => {
    const other = randomUUID();
    await pool.query(
      `insert into channel_sessions(id,organization_id,provider,waha_session_name,status,webhook_secret_encrypted,created_at)
       values($1,$2,'waha','warm-swapped','WORKING','\\x00'::bytea, now() - interval '2 years')`,
      [other, org],
    );
    // The old default stamped both columns with the same now(); a swap writes its own instant.
    await pool.query(`update channel_knobs set number_activated_at = created_at where channel_session_id = $1`, [session]);
    await pool.query(
      `insert into channel_knobs(organization_id,channel_session_id,number_activated_at) values($1,$2,$3)`,
      [org, other, new Date()],
    );
    await pool.query(readFileSync("supabase/migrations/20261223080400_9809_number_activation_date_is_optional.sql", "utf8"));
    expect(age((await loadChannelKnobs(pool, org, session)).numberActivatedAt)).toBe(365);
    expect(age((await loadChannelKnobs(pool, org, other)).numberActivatedAt)).toBe(0);
  });
});
