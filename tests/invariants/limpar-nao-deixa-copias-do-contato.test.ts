/**
 * «Clear data» promises a clean CRM: after it, the customer's name and phone are in no table, the four that only hold
 * copies included (event_log, agent_inbox_items, idempotency_keys, outbound_copies). The neighbour keeps every row.
 */
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { apagarDadosOperacionaisDaOrg } from "@/lib/settings/apagar-dados-operacionais";

const id = (grupo: string, org: number) => `98500000-${grupo}-4000-8000-${String(org).padStart(12, "0")}`;
const ORG = id("0000", 1);
const VIZINHA = id("0000", 2);
const NOME = ["Zulmira Copiada", "Vizinho Intacto"];
const FONE = ["+351911000111", "+351922000222"];
let db: Client;

/** The few calls the wipe makes to supabase-js, as SQL. */
function consulta(tabela: string, apaga: boolean) {
  const onde: string[] = [];
  const valores: unknown[] = [];
  const $ = (v: unknown) => `$${valores.push(v)}`;
  const condicao = (coluna: string, op: string, v: string) => {
    if (op === "like") return `${coluna} like ${$(v)}`;
    if (op === "eq") return `${coluna} = ${$(v)}`;
    if (op === "is") return `${coluna} is ${v === "true" ? "true" : "null"}`;
    if (op === "in") return `${coluna} = any(${$(v.slice(1, -1).split(","))})`;
    throw new Error(`operator not implemented: ${op}`);
  };
  let salto = 0;
  const q = {
    eq: (c: string, v: unknown) => (onde.push(`${c} = ${$(v)}`), q),
    lte: (c: string, v: unknown) => (onde.push(`${c} <= ${$(v)}`), q),
    not: (c: string, op: string, v: unknown) => (onde.push(`not (${condicao(c, op, String(v))})`), q),
    or: (expr: string) => {
      const m = /^(\w+)\.is\.null,(\w+)\.not\.in\.(\(.*\))$/.exec(expr);
      if (!m) throw new Error(`or() not implemented: ${expr}`);
      onde.push(`(${m[1]} is null or not (${condicao(m[2]!, "in", m[3]!)}))`);
      return q;
    },
    order: () => q,
    range: (de: number) => ((salto = de), q),
    maybeSingle: async () => {
      const r = await db.query(`select id from ${tabela} where ${onde.join(" and ")} order by id offset ${salto} limit 1`, valores);
      return { data: r.rows[0] ?? null, error: null };
    },
    then: (ok: (v: unknown) => unknown, falha: (e: unknown) => unknown) =>
      db
        .query(`${apaga ? "delete" : "select 1"} from ${tabela} where ${onde.join(" and ")}`, valores)
        .then((r) => ({ count: r.rowCount, error: null }), (e) => ({ count: null, error: e }))
        .then(ok, falha),
  };
  return q;
}
const cliente = {
  from: (tabela: string) => ({
    select: () => consulta(tabela, false),
    delete: () => consulta(tabela, true),
  }),
  storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) },
};

/** Every public table with a row that mentions this person, as `table:rows`. */
async function ondeAparece(n: number): Promise<string[]> {
  const tabelas = await db.query("select tablename from pg_tables where schemaname = 'public' order by 1");
  const achados: string[] = [];
  for (const { tablename } of tabelas.rows) {
    const r = await db.query(
      `select count(*)::int as n from public."${tablename}" t where position($1 in t::text) > 0 or position($2 in t::text) > 0`,
      [NOME[n], FONE[n]],
    );
    if (r.rows[0].n) achados.push(`${tablename}:${r.rows[0].n}`);
  }
  return achados;
}

async function semear(org: string, n: number) {
  const quem = `${NOME[n]} ${FONE[n]}`;
  const canal = id("2222", n + 1);
  await db.query(`insert into organizations (id, slug, legal_name, display_name) values ($1, $2, 'Org', 'Org')`, [org, `inv-9850-${n}`]);
  await db.query(`insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values ($1, $2, $3, '\\x00')`, [canal, org, `inv-9850-${n}`]);
  await db.query(`insert into contacts (organization_id, name) values ($1, $2)`, [org, quem]);
  await db.query(`insert into event_log (organization_id, event_type, entity_kind, payload) values ($1, 'message.received', 'message', jsonb_build_object('body_preview', $2::text))`, [org, quem]);
  await db.query(`insert into agent_inbox_items (organization_id, kind, title) values ($1, 'handoff', $2)`, [org, quem]);
  await db.query(`insert into idempotency_keys (organization_id, key, endpoint, request_hash, status_code, response_body) values ($1, 'k', 'e', '\\x00', 201, jsonb_build_object('name', $2::text))`, [org, quem]);
  await db.query(`insert into outbound_copies (organization_id, channel_session_id, normalized_text, normalized_hash) values ($1, $2, $3, 'h')`, [org, canal, quem]);
}

beforeAll(async () => {
  db = new Client({ connectionString: `postgres://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? "54329"}/postgres` });
  await db.connect();
  await semear(ORG, 0);
  await semear(VIZINHA, 1);
  // What the wipe has to leave: an erasure request still being served, work the knowledge indexer has to do,
  // and the platform's own creation receipt.
  await db.query(`insert into event_log (organization_id, event_type, entity_kind) values ($1, 'knowledge_source.updated', 'knowledge_source'), ($1, 'nuvemshop.product_synced', 'product'), ($1, 'lgpd.redact_received', 'lgpd_request')`, [ORG]);
  await db.query(`insert into agent_inbox_items (organization_id, kind, title, ref_kind) values ($1, 'other', 'fica', 'lgpd_request'), ($1, 'other', 'fica', 'lgpd_apagamento')`, [ORG]);
  await db.query(`insert into idempotency_keys (organization_id, key, endpoint, request_hash, tenant_creation_trusted) values ($1, 'plataforma', 'e', '\\x00', true)`, [ORG]);
});
afterAll(async () => {
  await db.end();
});

describe("clear data leaves no copy of the customer", () => {
  it("name and phone are nowhere afterwards, and the neighbour keeps every row", async () => {
    const antes = await ondeAparece(1);
    expect(await ondeAparece(0)).toEqual(
      expect.arrayContaining(["agent_inbox_items:1", "event_log:1", "idempotency_keys:1", "outbound_copies:1"]),
    );
    const r = await apagarDadosOperacionaisDaOrg(cliente as never, ORG);
    expect(r).toMatchObject({ ok: true });
    expect(await ondeAparece(0)).toEqual([]);
    expect(await ondeAparece(1)).toEqual(antes);
    const ficam = await db.query(
      `select event_type as o_que from event_log where organization_id = $1 and event_type in ('knowledge_source.updated', 'nuvemshop.product_synced', 'lgpd.redact_received')
       union all select ref_kind from agent_inbox_items where organization_id = $1 and ref_kind like 'lgpd%'
       union all select key from idempotency_keys where organization_id = $1
      `,
      [ORG],
    );
    expect(ficam.rows.map((r) => r.o_que).sort()).toEqual([
      "knowledge_source.updated",
      "lgpd.redact_received",
      "lgpd_apagamento",
      "lgpd_request",
      "nuvemshop.product_synced",
      "plataforma",
    ]);
  });
});
