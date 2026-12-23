import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Sends running at the same time cannot pass the number's daily cap together (9806). */
if (!process.env.TEST_DB_CONTAINER) throw new Error("rode via pnpm test:db");
const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 12,
});
const org = randomUUID();
const session = randomUUID();

beforeAll(async () => {
  await pool.query(
    `insert into organizations(id,slug,legal_name,display_name)
     values($1::uuid,$1::text,'Slot','Slot')`,
    [org],
  );
  await pool.query(
    `insert into channel_sessions(id,organization_id,provider,waha_session_name,status,webhook_secret_encrypted)
     values($1,$2,'waha','slot-test','WORKING','\\x00'::bytea)`,
    [session, org],
  );
});
afterAll(() => pool.end());

describe("fn_reservar_envio", () => {
  it("gives exactly the cap to twelve callers at once", async () => {
    const answers = await Promise.all(
      Array.from({ length: 12 }, () =>
        pool.query<{ id: string | null }>(
          `select fn_reservar_envio($1, $2, date_trunc('day', now()), 5) as id`,
          [org, session],
        ),
      ),
    );
    expect(answers.filter((a) => a.rows[0]!.id !== null)).toHaveLength(5);
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from pacing_ledger where channel_session_id = $1`,
      [session],
    );
    expect(rows[0]!.n).toBe(5);
  });

  it("takes a whole list or nothing, and a repeat of the same lot adds nothing", async () => {
    const take = async (quantas: number, lote: string) =>
      (
        await pool.query<{ id: string | null }>(
          `select fn_reservar_envio($1, $2, date_trunc('day', now()), 10, $3, $4) as id`,
          [org, session, quantas, lote],
        )
      ).rows[0]!.id;
    expect(await take(6, "list-a")).toBeNull(); // 5 taken above, 10 is the cap
    expect(await take(5, "list-a")).not.toBeNull();
    expect(await take(5, "list-a")).not.toBeNull();
    expect(await take(1, "list-b")).toBeNull();
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from pacing_ledger where channel_session_id = $1`,
      [session],
    );
    expect(rows[0]!.n).toBe(10);
  });

  it("counts only first approaches when the cap of the number does", async () => {
    await pool.query(`update pacing_ledger set abordagem = false where channel_session_id = $1`, [session]);
    const { rows } = await pool.query<{ so: string | null; todos: string | null }>(
      `select fn_reservar_envio($1, $2, date_trunc('day', now()), 10, 1, null, true) as so,
              fn_reservar_envio($1, $2, date_trunc('day', now()), 10) as todos`,
      [org, session],
    );
    expect(rows[0]!.so).not.toBeNull();
    expect(rows[0]!.todos).toBeNull();
  });

  it("is not callable by a signed-in user or anonymously", async () => {
    const { rows } = await pool.query<{ anon: boolean; auth: boolean }>(
      `select has_function_privilege('anon', 'fn_reservar_envio(uuid,uuid,timestamptz,integer,integer,text,boolean)', 'execute') as anon,
              has_function_privilege('authenticated', 'fn_reservar_envio(uuid,uuid,timestamptz,integer,integer,text,boolean)', 'execute') as auth`,
    );
    expect(rows[0]).toEqual({ anon: false, auth: false });
  });
});
