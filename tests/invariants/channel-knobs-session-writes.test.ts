import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

/** A member's own session never writes the pacing settings; the route does, with the service role. */
if (!process.env.TEST_DB_CONTAINER) throw new Error("rode via pnpm test:db");
const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 1,
});
afterAll(() => pool.end());

describe("channel_knobs", () => {
  it("refuses insert, update and delete from a signed-in session", async () => {
    const [org, user, session] = [randomUUID(), randomUUID(), randomUUID()];
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query(`insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'K','K')`, [org]);
      await c.query(`insert into auth.users(id,email) values($1,$2)`, [user, `${user}@example.com`]);
      await c.query(`insert into user_organizations(user_id,organization_id,role) values($1,$2,'admin')`, [user, org]);
      await c.query(
        `insert into channel_sessions(id,organization_id,waha_session_name,webhook_secret_encrypted) values($1::uuid,$2,$1::text,'\\x00')`,
        [session, org],
      );
      await c.query(
        `insert into channel_knobs(organization_id,channel_session_id,number_activated_at) values($1,$2,now())`,
        [org, session],
      );
      await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: "authenticated" })]);
      await c.query("set local role authenticated");
      const visible = await c.query("select 1 from channel_knobs where organization_id = $1", [org]);
      expect(visible.rowCount).toBe(1);
      // Since 9790 the session has no right to write here at all; before, the policies let it touch no row.
      for (const [write, values] of [
        ["update channel_knobs set number_activated_at = null where organization_id = $1", [org]],
        ["delete from channel_knobs where organization_id = $1", [org]],
        ["insert into channel_knobs(organization_id,channel_session_id) values($1,$2)", [org, session]],
      ] as const) {
        await c.query("savepoint attempt");
        await expect(c.query(write, [...values])).rejects.toThrow("permission denied");
        await c.query("rollback to savepoint attempt");
      }
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});
