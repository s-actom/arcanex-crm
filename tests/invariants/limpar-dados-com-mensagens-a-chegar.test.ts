/**
 * «Clear data» while the company is alive: messages keep arriving and the erasure queue changes the same rows. The wipe
 * runs here against the real database, through a client that turns its calls into SQL, so the two refusals it has to
 * survive are the ones PostgreSQL gives: a real deadlock (40P01) and a contact that got a new message (23503).
 */
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { apagarDadosOperacionaisDaOrg, type TabelaOperacional } from "@/lib/settings/apagar-dados-operacionais";

const id = (grupo: string, n = 1) => `98391000-${grupo}-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id("0000");
const CANAL = id("2222");
const contato = (n: number) => id("4444", n);
const ligar = async () => {
  const c = new Client({ connectionString: `postgres://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? "54329"}/postgres` });
  await c.connect();
  return c;
};

let limpeza: Client;
let rival: Client;
/** Runs right before each DELETE of the wipe reaches the database. */
let antesDeApagar: (tabela: string) => Promise<void> = async () => {};
const codigos: string[] = [];

/** The few calls the wipe makes to supabase-js, as SQL. The rows its filters keep do not exist here, so they are ignored. */
const semFiltro = <T extends object>(q: T) => Object.assign(q, { not: () => q, or: () => q });
const cliente = {
  from: (tabela: TabelaOperacional) => ({
    select: () => ({ eq: (_: string, org: string) => semFiltro({ order: () => ({ range: (de: number) => ({ maybeSingle: async () => {
      const r = await limpeza.query(`select id from ${tabela} where organization_id = $1 order by id offset $2 limit 1`, [org, de]);
      return { data: r.rows[0] ?? null, error: null };
    } }) }) }) }),
    // The steps before the roots (store notices, history cursors) have nothing to do in this company.
    update: () => semFiltro({ eq: () => semFiltro({ in: () => semFiltro({ eq: () => semFiltro({ not: () => Promise.resolve({ error: null }) }) }) }) }),
    delete: () => ({ eq: (_: string, org: string) => {
      const correr = async (limite: string | null) => {
        await antesDeApagar(tabela);
        try {
          const r = await limpeza.query(`delete from ${tabela} where organization_id = $1 and ($2::uuid is null or id <= $2)`, [org, limite]);
          return { count: r.rowCount, error: null };
        } catch (e) {
          const erro = e as { code: string; message: string };
          if (erro.code !== "42P01") codigos.push(erro.code); // a module never switched on has no table
          return { count: null, error: erro };
        }
      };
      return semFiltro({ lte: (_c: string, limite: string) => correr(limite), then: (ok: (v: unknown) => void, falha: (e: unknown) => void) => correr(null).then(ok, falha) });
    } }),
  }),
  storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) },
};
const limpar = () => apagarDadosOperacionaisDaOrg(cliente as never, ORG);
const chega = (n: number) => rival.query(`
  with v as (insert into conversations (id, organization_id, contact_id, channel_session_id) values (gen_random_uuid(), $1, $2, $3) returning id)
  insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, sent_via, body)
  select $1, v.id, $3, $2, 'text', 'inbound', 'external_device', 'ainda ai estao?' from v`, [ORG, contato(n), CANAL]);

beforeAll(async () => {
  [limpeza, rival] = [await ligar(), await ligar()];
  // The wipe is the one that notices the deadlock, as it is when the erasure pass holds more.
  await limpeza.query("set deadlock_timeout = '100ms'");
  await rival.query("set deadlock_timeout = '60s'");
  await rival.query(`insert into organizations (id, slug, legal_name, display_name) values ('${ORG}', 'inv-9839-limpar', 'A', 'A')`);
  await rival.query(`insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values ('${CANAL}', '${ORG}', 'inv-9839-limpar', '\\x00')`);
});
afterAll(async () => { await limpeza.end(); await rival.end(); });
beforeEach(async () => {
  codigos.length = 0;
  antesDeApagar = async () => {};
  await rival.query(`insert into contacts (id, organization_id, name) select ('98391000-4444-4000-8000-' || lpad(i::text, 12, '0'))::uuid, '${ORG}', 'C' || i from generate_series(1, 5) i on conflict do nothing`);
});

describe("clearing the data of a company that keeps working", () => {
  it("a deadlock with the erasure queue is not the end: the same batch goes again", async () => {
    let preso: Promise<unknown> | null = null;
    antesDeApagar = async (tabela) => {
      if (tabela !== "contacts" || preso) return;
      // The rival holds the last contact; the wipe takes the first ones and waits; then the rival asks for the first.
      await rival.query("begin");
      await rival.query(`select 1 from contacts where id = '${contato(5)}' for update`);
      preso = new Promise((ok) => setTimeout(ok, 50)).then(() => rival.query(`select 1 from contacts where id = '${contato(1)}' for update`)).then(() => rival.query("commit"));
    };
    const r = await limpar();
    await preso;
    expect(codigos).toEqual(["40P01"]);
    expect(r).toMatchObject({ ok: true, counts: { contacts: 5 } });
  });

  it("a message that arrives during the wipe goes too, and is counted", async () => {
    await chega(1);
    let faltam = 2;
    antesDeApagar = async (tabela) => { if (tabela === "contacts" && faltam-- > 0) await chega(1 + faltam); };
    const r = await limpar();
    expect(codigos).toEqual(["23503", "23503"]);
    expect(r).toMatchObject({ ok: true, counts: { contacts: 5, conversations: 3, messages: 3 } });
    expect((await rival.query(`select count(*)::int as n from messages where organization_id = '${ORG}'`)).rows[0].n).toBe(0);
  });
});
