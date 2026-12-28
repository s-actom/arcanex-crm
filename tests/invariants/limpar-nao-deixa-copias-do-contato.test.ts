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
/** Runs once, when the wipe is already deleting the roots. */
let aMeio: (() => Promise<unknown>) | null = null;
function consulta(tabela: string, apaga: boolean, muda?: Record<string, unknown>, colunas = "1") {
  const onde: string[] = [];
  const valores: unknown[] = [];
  const $ = (v: unknown) => `$${valores.push(v)}`;
  const sets = Object.entries(muda ?? {}).map(([c, v]) => `${c} = ${$(v)}`);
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
    in: (c: string, v: unknown[]) => (onde.push(`${c} = any(${$(v)})`), q),
    order: () => q,
    limit: () => q,
    range: (de: number) => ((salto = de), q),
    maybeSingle: async () => {
      const r = await db.query(`select id from ${tabela} where ${onde.join(" and ")} order by id offset ${salto} limit 1`, valores);
      return { data: r.rows[0] ?? null, error: null };
    },
    then: async (ok: (v: unknown) => unknown, falha: (e: unknown) => unknown) => {
      if (apaga && tabela === "messages" && aMeio) {
        const chega = aMeio;
        aMeio = null;
        await chega();
      }
      return db
        .query(
          muda
            ? `update ${tabela} set ${sets.join(", ")} where ${onde.join(" and ")}`
            : `${apaga ? "delete" : `select ${colunas}`} from ${tabela} where ${onde.join(" and ") || "true"}`,
          valores,
        )
        .then((r) => ({ data: r.rows, count: r.rowCount, error: null }), (e) => ({ data: null, count: null, error: e }))
        .then(ok, falha);
    },
  };
  return q;
}
const cliente = {
  from: (tabela: string) => ({
    select: (colunas?: string) => consulta(tabela, false, undefined, colunas),
    delete: () => consulta(tabela, true),
    update: (muda: Record<string, unknown>) => consulta(tabela, false, muda),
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
  // A store notice still waiting to be replayed, an erasure notice still being served, a history import that
  // stopped in the middle of this person's chat, and a reservation of the hotel module.
  for (const [provider, tipo] of [["yampi", "order.created"], ["nuvemshop", "customer/redact"]]) {
    await db.query(
      `insert into webhook_events_log (organization_id, provider, http_method, event_type, external_id, status, attempts, valid_signature, raw_body, payload_parsed, headers)
       values ($1, $2, 'POST', $3, $4, 'received', 1, true, $5::text, jsonb_build_object('name', $5::text), '{}')`,
      [org, provider, tipo, `${provider}-${n}`, tipo === "customer/redact" ? "redact" : quem],
    );
  }
  await db.query(
    `insert into importacoes_de_historico (organization_id, channel_session_id, status, dias, cursor)
     values ($1, $2, 'erro', 30, jsonb_build_object('indiceConversa', 3, 'offsetMensagens', 50, 'conferida', true, 'desde', 1, 'fichaContactId', gen_random_uuid(), 'fichaChatId', $3::text))`,
    [org, canal, `${FONE[n]!.slice(1)}@c.us`],
  );
  await db.query(
    `with p as (insert into hotelaria_propriedades (organization_id, nome, path_token, segredo_cifrado) values ($1, 'Casa', repeat($3::text, 32), '\\x00') returning id)
     insert into hotelaria_reservas (organization_id, propriedade_id, external_id, status, chegada, saida, observacoes)
     select $1, p.id, 'r1', 'confirmada', current_date, current_date + 1, $2 from p`,
    [org, quem, String(n)],
  );
  await db.query(`update hotelaria_propriedades set amostra = jsonb_build_object('guest', $2::text), amostra_em = now(), capturando_amostra = true where organization_id = $1`, [org, quem]);
  await db.query(`insert into hotelaria_recebimentos (organization_id, propriedade_id, origem, chave, estado, external_id) select $1, id, 'webhook', 'h', 'processado', 'r1' from hotelaria_propriedades where organization_id = $1`, [org]);
}
/** The reservations of one organization: what the hotel business keeps, and whether notes are left. */
const reservas = async (org: string) =>
  (await db.query(`select external_id || ':' || status || ':' || (saida - chegada) || ':' || (observacoes is null) as r from hotelaria_reservas where organization_id = $1`, [org])).rows.map((r) => r.r);
/** Where the history import of one organization would resume, and the chat it holds. */
const cursorDe = async (org: string) =>
  (await db.query(`select cursor - 'fichaContactId' as c from importacoes_de_historico where organization_id = $1`, [org])).rows[0].c;
/** Store notices: status, and whether the body is gone. */
const avisos = async (org: string) =>
  (await db.query(`select event_type || ':' || status || ':' || (raw_body is null and payload_parsed is null and headers is null) as a from webhook_events_log where organization_id = $1 order by 1`, [org])).rows.map((r) => r.a);

beforeAll(async () => {
  db = new Client({ connectionString: `postgres://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? "54329"}/postgres` });
  await db.connect();
  await db.query("select public.fn_hotelaria_provisionar()");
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
    // The hotel system sends a reservation in the middle of the wipe.
    aMeio = () =>
      db.query(
        `with r as (insert into hotelaria_reservas (organization_id, propriedade_id, external_id, status, chegada, saida, observacoes)
                    select organization_id, id, 'r2', 'confirmada', current_date, current_date + 2, $2 from hotelaria_propriedades where organization_id = $1 returning propriedade_id, id)
         insert into hotelaria_recebimentos (organization_id, propriedade_id, origem, chave, estado, external_id, reserva_id)
         select $1, propriedade_id, 'webhook', 'h2', 'processado', 'r2', id from r`,
        [ORG, `${NOME[0]} ${FONE[0]}`],
      );
    const r = await apagarDadosOperacionaisDaOrg(cliente as never, ORG);
    expect(r).toMatchObject({ ok: true });
    expect(aMeio).toBeNull();
    expect((await reservas(ORG)).sort()).toEqual(["r1:confirmada:1:true", "r2:confirmada:2:true"]);
    expect(await reservas(VIZINHA)).toEqual(["r1:confirmada:1:false"]);
    // Without its receipt, the hotel sending the same reservation again writes the guest back.
    const recibos = async (org: string) => (await db.query("select count(*)::int as n from hotelaria_recebimentos where organization_id = $1", [org])).rows[0].n;
    expect([await recibos(ORG), await recibos(VIZINHA)]).toEqual([0, 1]);
    expect(await avisos(ORG)).toEqual(["customer/redact:received:false", "order.created:processed:true"]);
    expect(await avisos(VIZINHA)).toEqual(["customer/redact:received:false", "order.created:received:false"]);
    // Read again from the start of that conversation, so that resuming decides the record anew.
    expect(await cursorDe(ORG)).toEqual({ indiceConversa: 3, offsetMensagens: 0, conferida: false, desde: 1 });
    expect(await cursorDe(VIZINHA)).toMatchObject({ offsetMensagens: 50, fichaChatId: "351922000222@c.us" });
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

  it("an installation that never switched the hotel module on is cleared all the same", async () => {
    await db.query("drop table hotelaria_recebimentos, hotelaria_reservas, hotelaria_propriedades cascade");
    expect(await apagarDadosOperacionaisDaOrg(cliente as never, ORG)).toMatchObject({ ok: true });
  });
});
