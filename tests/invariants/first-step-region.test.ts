/**
 * The region of a new company (time zone, currency, country) in the first onboarding step.
 * One database call decides and writes: whole region or nothing, never over a choice made in
 * Settings, never once the company keeps anything with a price.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
type Region = [timezone: string, currency: string | null, country: string | null];
const SAO_PAULO: Region = ["America/Sao_Paulo", "BRL", "BR"];
const MANAUS: Region = ["America/Manaus", "BRL", "BR"];
const LISBON: Region = ["Europe/Lisbon", "EUR", "PT"];
const LONDON: Region = ["Europe/London", "USD", null];

let db: pg.PoolClient;
let org: string;

const newCompany = async (client: pg.PoolClient | pg.Pool, id: string) =>
  client.query("insert into organizations(id,slug,display_name,legal_name) values($1,$2,'P','P')", [id, `region-${id}`]);
const firstStep = async (client: pg.PoolClient, id: string, [timezone, currency, country]: Region) =>
  (
    await client.query("select fn_set_region_from_first_step($1,$2,$3,$4) zone", [id, timezone, currency, country])
  ).rows[0].zone as string | null;
const region = async (client: pg.PoolClient | pg.Pool, id: string) => {
  const { rows } = await client.query(
    "select timezone, currency, country, region_undecided from organizations where id=$1",
    [id],
  );
  return [rows[0].timezone, rows[0].currency, rows[0].country, rows[0].region_undecided];
};
const settings = (client: pg.PoolClient, id: string, [timezone, currency, country]: Region) =>
  client.query("update organizations set timezone=$2, currency=$3, country=$4 where id=$1", [id, timezone, currency, country]);

beforeEach(async () => {
  db = await pool.connect();
  await db.query("begin");
  org = randomUUID();
  await newCompany(db, org);
});
afterEach(async () => {
  await db.query("rollback");
  db.release();
});
afterAll(() => pool.end());

describe("an open company", () => {
  it("takes the whole region and stays open", async () => {
    expect(await firstStep(db, org, LISBON)).toBe("Europe/Lisbon");
    expect(await region(db, org)).toEqual([...LISBON, true]);
  });

  it("follows every trip back to the step", async () => {
    for (const step of [LISBON, SAO_PAULO, LONDON, LISBON, LONDON, MANAUS]) {
      expect(await firstStep(db, org, step)).toBe(step[0]);
      expect(await region(db, org)).toEqual([...step, true]);
    }
  });

  it("a zone that names no place moves only the zone", async () => {
    await firstStep(db, org, LISBON);
    expect(await firstStep(db, org, ["UTC", null, null])).toBe("UTC");
    expect(await region(db, org)).toEqual(["UTC", "EUR", "PT", true]);
  });

  it("touches no other company", async () => {
    const other = randomUUID();
    await newCompany(db, other);
    await firstStep(db, org, LISBON);
    expect(await region(db, other)).toEqual(["America/Sao_Paulo", "BRL", null, true]);
  });

  it("the event types follow the zone, as with any other write", async () => {
    await firstStep(db, org, LISBON);
    const { rows } = await db.query("select distinct service_timezone zone from calendar_event_types where organization_id=$1", [org]);
    expect(rows).toEqual([{ zone: "Europe/Lisbon" }]);
  });
});

describe("a company whose region was chosen, or that existed before", () => {
  it.each([
    ["another country", LISBON],
    ["the same country", MANAUS],
  ])("is never changed by the first step: %s", async (_name, step) => {
    await settings(db, org, SAO_PAULO);
    expect(await firstStep(db, org, step)).toBe("America/Sao_Paulo");
    expect(await region(db, org)).toEqual([...SAO_PAULO, false]);
  });

  it("passes with its own zone, keeping its currency", async () => {
    await settings(db, org, ["Europe/Lisbon", "USD", "PT"]);
    expect(await firstStep(db, org, LISBON)).toBe("Europe/Lisbon");
    expect(await region(db, org)).toEqual(["Europe/Lisbon", "USD", "PT", false]);
  });

  it("answers nothing for a company that finished the wizard, or that does not exist", async () => {
    await db.query("update organizations set onboarded_at=now() where id=$1", [org]);
    expect(await firstStep(db, org, LISBON)).toBeNull();
    expect(await region(db, org)).toEqual(["America/Sao_Paulo", "BRL", null, true]);
    expect(await firstStep(db, randomUUID(), LISBON)).toBeNull();
  });
});

/** Every table that keeps an amount or a currency of the company's business, and one column that does. */
const PRICED: Record<string, string> = {
  ad_conversion_dispatches: "value_cents",
  calendar_event_types: "default_price_cents",
  catalog_products: "preco_cents",
  crm_leads: "currency",
  crm_proposal_items: "preco_unitario_cents",
  crm_proposals: "moeda",
  financial_accounts: "currency",
  financial_entries: "amount_cents",
  honorarios_contratos: "valor_fixo_cents",
  honorarios_parcelas: "valor_cents",
  nuvemshop_products: "price_cents",
  orders: "total_cents",
  pagamento_recebimentos: "valor_cents",
  recurring_entries: "amount_cents",
  tabela_de_valores_itens: "valor_brl_limite_cents",
  vendas_registradas: "valor_cents",
};
/** What the installation charges or spends (AI, subscription). Never the company's prices. */
const COSTS = [
  "agent_turn_traces",
  "ai_agent_runs",
  "ai_agent_versions",
  "ai_budgets",
  "ai_invocations",
  "cobranca_assinaturas",
  "jev_router_decisions",
  "llm_calls",
];

describe("a company that already keeps prices", () => {
  /** One row with only what matters: constraints and triggers of the table are not under test. */
  const bareRow = async (table: string, column: string, value: string) => {
    await db.query("set constraints all immediate");
    await db.query("set local session_replication_role = replica");
    const { rows } = await db.query(
      `select format('alter table public.%I drop constraint %I cascade', conrelid::regclass, conname) ddl
         from pg_constraint where conrelid=$1::regclass and contype in ('c','p','u')
       union all
       select format('alter table public.%I alter column %I drop not null', $1::regclass, attname)
         from pg_attribute where attrelid=$1::regclass and attnum>0 and attnotnull and not attisdropped`,
      [`public.${table}`],
    );
    for (const { ddl } of rows) await db.query(ddl);
    await db.query(`insert into ${table}(organization_id,${column}) values($1,$2)`, [org, value]);
    await db.query("set local session_replication_role = origin");
  };
  const refused = async () => {
    expect(await firstStep(db, org, LISBON)).toBe("America/Sao_Paulo");
    expect(await region(db, org)).toEqual(["America/Sao_Paulo", "BRL", null, true]);
    expect(await firstStep(db, org, SAO_PAULO)).toBe("America/Sao_Paulo");
  };

  it.each(Object.entries(PRICED))("keeps its region: %s", async (table, column) => {
    if (table.startsWith("honorarios")) await db.query("select fn_honorarios_provisionar()");
    await bareRow(table, column, /currency|moeda/.test(column) ? "BRL" : "15000");
    await refused();
  });

  it("knows every table with money, and nothing else counts as a price", async () => {
    await db.query("select fn_honorarios_provisionar()");
    const { rows } = await db.query(
      `select distinct c.relname from pg_class c join pg_attribute a on a.attrelid=c.oid
        where c.relnamespace='public'::regnamespace and c.relkind in ('r','p') and a.attnum>0 and not a.attisdropped
          and a.attname ~ '(^|_)(cents|centavos|currency|moeda|price|preco)$' and a.atttypid <> 'bool'::regtype
          and exists(select 1 from pg_attribute o where o.attrelid=c.oid and o.attname='organization_id')`,
    );
    // A new table lands here on purpose: decide whether it is a price (nothing to do) or a cost (exempt it).
    expect(rows.map((r) => r.relname).sort()).toEqual([...Object.keys(PRICED), ...COSTS].sort());
  });

  it.each(COSTS)("%s is a cost of the installation: the company stays open", async (table) => {
    const { rows } = await db.query(
      `select attname from pg_attribute where attrelid=$1::regclass and attname ~ '_cents$' limit 1`,
      [`public.${table}`],
    );
    await bareRow(table, rows[0].attname, "1");
    expect(await firstStep(db, org, LISBON)).toBe("Europe/Lisbon");
  });

  it("counts a sales goal in money, not one in number of sales", async () => {
    await bareRow("crm_metas", "indicador", "vendas_ganhas");
    expect(await firstStep(db, org, LISBON)).toBe("Europe/Lisbon");
    await firstStep(db, org, SAO_PAULO);
    await db.query("update crm_metas set indicador='valor_vendido' where organization_id=$1", [org]);
    expect(await firstStep(db, org, LISBON)).toBe("America/Sao_Paulo");
  });

  it("counts the AI's price limits", async () => {
    await db.query(`insert into promise_table_versions(organization_id,values) values($1,'{"minPriceCents":15000}')`, [org]);
    await refused();
  });

  it("counts a contact's money field, not a text one", async () => {
    await db.query("insert into contacts(organization_id,name,custom_fields) values($1,'C','{\"budget\":1500}')", [org]);
    const field = (type: string) =>
      db.query("update crm_pipelines set settings=jsonb_build_object('fields',jsonb_build_array(jsonb_build_object('key','budget','type',$2::text))) where organization_id=$1", [org, type]);
    await field("text");
    expect(await firstStep(db, org, LISBON)).toBe("Europe/Lisbon");
    await firstStep(db, org, SAO_PAULO);
    await field("currency");
    expect(await firstStep(db, org, LISBON)).toBe("America/Sao_Paulo");
  });

  it("prices of another company do not count", async () => {
    const other = randomUUID();
    await newCompany(db, other);
    await db.query("insert into catalog_products(organization_id,codigo,nome,preco_cents) values($1,'X','X',15000)", [other]);
    expect(await firstStep(db, org, LISBON)).toBe("Europe/Lisbon");
  });
});

describe("at the same moment", () => {
  const committed: string[] = [];
  afterEach(async () => {
    for (const id of committed.splice(0)) await pool.query("delete from organizations where id=$1", [id]);
  });
  const shared = async () => {
    const id = randomUUID();
    await newCompany(pool, id);
    committed.push(id);
    return id;
  };
  /** `first` holds its transaction open; `second` starts, must wait for it, and sees its result. */
  const race = async <T>(first: (c: pg.PoolClient) => Promise<unknown>, second: (c: pg.PoolClient) => Promise<T>) => {
    const [a, b] = [await pool.connect(), await pool.connect()];
    try {
      await a.query("begin");
      await first(a);
      const { rows } = await b.query("select pg_backend_pid() pid");
      let settled = false;
      const later = second(b).finally(() => (settled = true));
      for (let i = 0; i < 100 && !settled; i++) {
        const { rows: w } = await db.query("select wait_event_type t from pg_stat_activity where pid=$1", [rows[0].pid]);
        if (w[0]?.t === "Lock") break;
        await db.query("select pg_sleep(0.02)");
      }
      expect(settled).toBe(false);
      await a.query("commit");
      return await later;
    } finally {
      await a.query("rollback");
      a.release();
      b.release();
    }
  };

  it("two people in the first step leave one whole region", async () => {
    const id = await shared();
    await race((c) => firstStep(c, id, LISBON), (c) => firstStep(c, id, SAO_PAULO));
    expect(await region(pool, id)).toEqual([...SAO_PAULO, true]);
    await race((c) => firstStep(c, id, SAO_PAULO), (c) => firstStep(c, id, LISBON));
    expect(await region(pool, id)).toEqual([...LISBON, true]);
  });

  it.each([
    ["another country", ["America/Mexico_City", "MXN", "XX"] as Region],
    ["the same country", MANAUS],
  ])("a choice in Settings wins over the first step: %s", async (_name, choice) => {
    const id = await shared();
    expect(await race((c) => settings(c, id, choice), (c) => firstStep(c, id, SAO_PAULO))).toBe(choice[0]);
    expect(await region(pool, id)).toEqual([...choice, false]);
  });

  it("a choice in Settings wins when it comes right after", async () => {
    const id = await shared();
    await race((c) => firstStep(c, id, LISBON), (c) => settings(c, id, MANAUS));
    expect(await region(pool, id)).toEqual([...MANAUS, false]);
  });

  it("a price saved in the meantime keeps the currency", async () => {
    const id = await shared();
    const zone = await race(
      (c) => c.query("insert into catalog_products(organization_id,codigo,nome,preco_cents) values($1,'X','X',15000)", [id]),
      (c) => firstStep(c, id, LISBON),
    );
    expect(zone).toBe("America/Sao_Paulo");
    expect(await region(pool, id)).toEqual(["America/Sao_Paulo", "BRL", null, true]);
  });
});

describe("who may call it", () => {
  it("only the server", async () => {
    const { rows } = await db.query(
      `select p.proname, r.rolname, has_function_privilege(r.rolname, p.oid, 'execute') allowed
         from pg_proc p cross join pg_roles r
        where p.proname in ('fn_set_region_from_first_step','fn_organization_has_prices','fn_apply_new_organization_region')
          and r.rolname in ('anon','authenticated','service_role') order by 1,2`,
    );
    expect(rows).toHaveLength(9);
    expect(rows.filter((r) => r.allowed && r.rolname !== "service_role")).toEqual([]);
  });

  it("works with the role the server uses", async () => {
    await db.query("set local role service_role");
    expect(await firstStep(db, org, LISBON)).toBe("Europe/Lisbon");
  });
});
