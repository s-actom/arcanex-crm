/**
 * The daily slot when a job is repeated, and who may write the ledger (volume review E1, E2, A2).
 */
import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { reservarVagaDoNumero } from "@/lib/agent-engine/guardrails/before-send";
import { reservarVaga } from "@/lib/agent-engine/pacing/vaga";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
});
afterAll(() => pool.end());

const org = randomUUID();
const canal = randomUUID();
const agora = new Date("2026-07-17T13:00:00.000Z");

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values ($1::uuid, $1::text, 'Slot', 'Slot')`,
    [org],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
     values ($1::uuid, $2, $1::text, '\\x00')`,
    [canal, org],
  );
});

const linhas = async (desde = new Date(0)) =>
  (
    await pool.query<{ n: number }>(
      "select count(*)::int n from pacing_ledger where organization_id = $1 and sent_at >= $2",
      [org, desde],
    )
  ).rows[0]!.n;
const limpar = () => pool.query("delete from pacing_ledger where organization_id = $1", [org]);

const envio = (jobId: string) =>
  ({
    pool,
    tenantId: org,
    channelSessionId: canal,
    leadId: randomUUID(),
    jobId,
    now: agora,
    crmDailyLimit: 1,
    log: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} },
  }) as unknown as Parameters<typeof reservarVagaDoNumero>[0];

describe("the slot of a repeated job", () => {
  it("repeating the job takes its slot back, even with the cap full; another job does not", async () => {
    await limpar();
    const job = randomUUID();
    const primeira = await reservarVagaDoNumero(envio(job));
    expect(primeira.vaga).toBeTruthy();
    expect(primeira.retomada).toBe(false);

    const repetida = await reservarVagaDoNumero(envio(job));
    expect(repetida).toMatchObject({ vaga: primeira.vaga, retomada: true });
    expect(await linhas()).toBe(1);

    expect((await reservarVagaDoNumero(envio(randomUUID()))).vaga).toBeNull();
  });

  it("a lot repeated after midnight counts on the new day", async () => {
    await limpar();
    const hoje = new Date(Date.now() - 1000);
    const pedido = { organizationId: org, channelSessionId: canal, teto: 20, quantas: 20, lote: "draft" };
    await reservarVaga(pool, { ...pedido, desde: new Date(0) });
    await pool.query("update pacing_ledger set sent_at = sent_at - interval '2 days' where organization_id = $1", [org]);

    expect(await reservarVaga(pool, { ...pedido, desde: hoje })).toBeTruthy();
    expect(await linhas(hoje)).toBe(20);
    expect(await reservarVaga(pool, { ...pedido, lote: "other", desde: hoje })).toBeNull();
  });
});

describe("the age of a number without a declared date", () => {
  it("the new-number hold is released when the channel itself is old", async () => {
    const velho = randomUUID();
    await pool.query(
      `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, created_at)
       values ($1::uuid, $2, $1::text, '\\x00', now() - interval '60 days')`,
      [velho, org],
    );
    await pool.query("select fn_go_live_solta_numero_formado()");
    const { rows } = await pool.query<{ channel_session_id: string }>(
      "select channel_session_id from channel_session_health where organization_id = $1 and health_released_at is not null",
      [org],
    );
    expect(rows.map((r) => r.channel_session_id)).toEqual([velho]);
  });
});

describe("the ledger is written by the server only", () => {
  it.each(["authenticated", "anon"])("%s cannot insert, update or delete", async (papel) => {
    const client = await pool.connect();
    try {
      for (const sql of [
        `insert into pacing_ledger (organization_id, channel_session_id) values ('${org}', '${canal}')`,
        "update pacing_ledger set sent_at = now()",
        "delete from pacing_ledger",
      ]) {
        await client.query("begin");
        await client.query(`set local role ${papel}`);
        await expect(client.query(sql)).rejects.toThrow(/permission denied/);
        await client.query("rollback");
      }
    } finally {
      client.release();
    }
  });
});
