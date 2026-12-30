/**
 * A link between two rows stays inside one organization. For each link: an id of
 * another organization is refused exactly like an id that does not exist, the
 * organization's own id works, on creation and on change. Also the money flows
 * and the SQL readers around these links. Every case is rolled back.
 */
import { randomInt, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  haQuemAtendaASessao,
  palavrasDeQuemPodeAtender,
} from "@/lib/ai/agents/quem-atende-a-sessao";
import { aggregateFollowupOutcomes } from "@/lib/followup/outcome-stats";
import { createPgAdminClient } from "@/lib/followup/turn-bridge";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 1,
});
const PLATFORM = "e3400000-0000-4000-8000-000000000021";

let db: pg.PoolClient;
let a: string;
let b: string;

type Row = Record<string, unknown>;

async function insert(table: string, row: Row): Promise<string> {
  const id = randomUUID();
  const all = { id, ...row };
  const keys = Object.keys(all);
  await db.query(
    `insert into public.${table} (${keys.join(",")}) values (${keys.map((_, i) => `$${i + 1}`).join(",")})`,
    Object.values(all),
  );
  return id;
}

/** Rows written without keys or triggers, as data that predates the current rules. */
async function legacy<T>(write: () => Promise<T>): Promise<T> {
  await db.query("set local session_replication_role = replica");
  const result = await write();
  await db.query("set local session_replication_role = origin");
  return result;
}

const channel = (org: string) =>
  insert("channel_sessions", {
    organization_id: org,
    waha_session_name: randomUUID(),
    webhook_secret_encrypted: Buffer.from([0]),
  });
const contact = (org: string) =>
  insert("contacts", { organization_id: org, display_name: "Contact" });
const agent = (org: string) =>
  insert("ai_agents", { organization_id: org, name: `Agent ${randomUUID()}`, system_prompt: "x" });
const pipeline = (org: string) =>
  insert("crm_pipelines", {
    organization_id: org,
    name: "P",
    slug: `p-${randomUUID().slice(0, 8)}`,
  });
const stage = async (org: string, pipelineId?: string) =>
  insert("crm_stages", {
    organization_id: org,
    pipeline_id: pipelineId ?? (await pipeline(org)),
    name: `S ${randomUUID()}`,
    slug: `s-${randomUUID().slice(0, 8)}`,
    position: randomInt(1, 100000),
  });
async function lead(org: string): Promise<{ id: string; contact: string }> {
  const p = await pipeline(org);
  const c = await contact(org);
  const id = await insert("crm_leads", {
    organization_id: org,
    pipeline_id: p,
    stage_id: await stage(org, p),
    contact_id: c,
    title: "Lead",
    position_in_stage: 1,
  });
  return { id, contact: c };
}
const eventType = (org: string) =>
  insert("calendar_event_types", {
    organization_id: org,
    name: "T",
    slug: `t-${randomUUID()}`,
    duration_minutes: 30,
  });
const version = async (org: string, channelId?: string, extra: Row = {}) =>
  insert("ai_agent_versions", {
    organization_id: org,
    agent_id: await agent(org),
    version_number: randomInt(1, 100000),
    system_prompt: "x",
    provider: "anthropic",
    model: "m",
    status: "draft",
    channel_session_id: channelId ?? (await channel(org)),
    ...extra,
  });
const router = async (org: string, channelId?: string, active = false) =>
  insert("ai_routers", {
    organization_id: org,
    name: "Router",
    channel_session_id: channelId ?? (await channel(org)),
    is_active: active,
  });
const member = (org: string, routerId: string, agentId: string) =>
  insert("ai_router_members", {
    organization_id: org,
    router_id: routerId,
    agent_id: agentId,
    intent_name: randomUUID(),
    intent_description: "d",
  });
const account = (org: string) =>
  insert("financial_accounts", { organization_id: org, name: `Cash ${randomUUID()}` });
const entry = async (org: string, extra: Row = {}) =>
  insert("financial_entries", {
    organization_id: org,
    account_id: await account(org),
    direction: "out",
    amount_cents: 100,
    ...extra,
  });
const template = async (org: string) =>
  insert("recurring_entries", {
    organization_id: org,
    name: "Rent",
    account_id: await account(org),
    direction: "out",
    amount_cents: 100,
    day_of_month: 1,
  });
const flowVersion = (org: string) =>
  insert("followup_flow_versions", { organization_id: org, graph: { nodes: [] } });
const pointer = (org: string) =>
  insert("followup_flow_pointers", { organization_id: org, name: `Flow ${randomUUID()}` });
const enrollment = async (org: string, pointerId?: string) =>
  insert("followup_enrollments", {
    organization_id: org,
    pointer_id: pointerId ?? (await pointer(org)),
    version_id: await flowVersion(org),
    contact_id: await contact(org),
    current_node_id: "n",
    status: "completed",
  });
const company = (org: string) =>
  insert("companies", { organization_id: org, legal_name: "Company" });
const person = (org: string) => insert("people", { organization_id: org, full_name: "Person" });
const importRow = async (org: string, extra: Row) =>
  insert("import_rows", {
    organization_id: org,
    batch_id: await insert("import_batches", { organization_id: org, filename: "f.csv" }),
    row_number: randomInt(1, 100000),
    ...extra,
  });

/** One source per organization and test: the schema allows no second one. */
async function knowledgeSource(org: string): Promise<string> {
  const { rows } = await db.query(
    "select id from ai_knowledge_sources where organization_id = $1",
    [org],
  );
  return (
    rows[0]?.id ??
    insert("ai_knowledge_sources", {
      organization_id: org,
      agent_id: await agent(org),
      source_type: "faq",
    })
  );
}

/** The one pipeline of an organization used by the webhook source cases. */
async function board(org: string): Promise<string> {
  const { rows } = await db.query(
    "select id from crm_pipelines where organization_id = $1 and name = 'Board'",
    [org],
  );
  return (
    rows[0]?.id ?? insert("crm_pipelines", { organization_id: org, name: "Board", slug: "board" })
  );
}

interface Link {
  table: string;
  column: string;
  targetTable: string;
  target: (org: string) => Promise<string>;
  referrer: (org: string, target: string) => Promise<string>;
}
const link = (
  table: string,
  column: string,
  targetTable: string,
  target: Link["target"],
  referrer: Link["referrer"],
): Link => ({ table, column, targetTable, target, referrer });

const MONEY_LINKS = [
  link("financial_entries", "recurring_entry_id", "recurring_entries", template, (org, id) =>
    entry(org, {
      recurring_entry_id: id,
      origin: "recurring",
      entry_date: `${randomInt(2030, 2900)}-01-01`,
    }),
  ),
  link(
    "financial_entries",
    "reverses_entry_id",
    "financial_entries",
    (org) => entry(org),
    (org, id) => entry(org, { reverses_entry_id: id, origin: "reversal" }),
  ),
];

const LINKS: Link[] = [
  link(
    "calendar_appointments",
    "event_type_id",
    "calendar_event_types",
    eventType,
    async (org, id) => {
      const start = Date.now() + randomInt(1, 100000) * 3_600_000;
      return insert("calendar_appointments", {
        organization_id: org,
        event_type_id: id,
        contact_id: await contact(org),
        title: "T",
        starts_at: new Date(start),
        ends_at: new Date(start + 1_800_000),
        status: "confirmed",
      });
    },
  ),
  link("crm_lead_activities", "actor_agent_id", "ai_agents", agent, async (org, id) => {
    const l = await lead(org);
    return insert("crm_lead_activities", {
      organization_id: org,
      lead_id: l.id,
      contact_id: l.contact,
      type: "note",
      source_module: "crm",
      actor_agent_id: id,
    });
  }),
  link("crm_lead_activities", "contact_id", "contacts", contact, async (org, id) =>
    insert("crm_lead_activities", {
      organization_id: org,
      lead_id: (await lead(org)).id,
      contact_id: id,
      type: "note",
      source_module: "crm",
    }),
  ),
  link("ai_agent_versions", "channel_session_id", "channel_sessions", channel, (org, id) =>
    version(org, id),
  ),
  link(
    "ai_chunks",
    "kb_version_id",
    "ai_knowledge_versions",
    async (org) =>
      insert("ai_knowledge_versions", {
        organization_id: org,
        agent_id: await agent(org),
        version_number: randomInt(1, 100000),
      }),
    async (org, id) =>
      insert("ai_chunks", {
        organization_id: org,
        knowledge_source_id: await knowledgeSource(org),
        kb_version_id: id,
        position: 1,
        content: "c",
        content_hash: randomUUID(),
        token_count: 1,
        embedding: `[${Array(1536).fill(0.1).join(",")}]`,
      }),
  ),
  link(
    "ai_router_members",
    "router_id",
    "ai_routers",
    (org) => router(org),
    async (org, id) => member(org, id, await agent(org)),
  ),
  link("ai_routers", "channel_session_id", "channel_sessions", channel, (org, id) =>
    router(org, id),
  ),
  link(
    "demandas",
    "agent_case_id",
    "agent_cases",
    async (org) =>
      insert("agent_cases", {
        organization_id: org,
        conversation_id: await insert("conversations", {
          organization_id: org,
          contact_id: await contact(org),
          channel_session_id: await channel(org),
        }),
        title: "t",
        summary: "s",
        blocker: "b",
      }),
    async (org, id) =>
      insert("demandas", {
        organization_id: org,
        contact_id: await contact(org),
        agent_case_id: id,
      }),
  ),
  ...MONEY_LINKS,
  link(
    "followup_enrollment_events",
    "enrollment_id",
    "followup_enrollments",
    (org) => enrollment(org),
    (org, id) =>
      insert("followup_enrollment_events", {
        organization_id: org,
        enrollment_id: id,
        node_id: "n",
        event_type: "x",
      }),
  ),
  link("followup_enrollments", "pointer_id", "followup_flow_pointers", pointer, (org, id) =>
    enrollment(org, id),
  ),
  link(
    "followup_flow_pointers",
    "active_version_id",
    "followup_flow_versions",
    flowVersion,
    (org, id) =>
      insert("followup_flow_pointers", {
        organization_id: org,
        name: `Flow ${randomUUID()}`,
        active_version_id: id,
      }),
  ),
  link("import_rows", "company_id", "companies", company, (org, id) =>
    importRow(org, { company_id: id }),
  ),
  link("import_rows", "person_id", "people", person, (org, id) =>
    importRow(org, { person_id: id }),
  ),
  link(
    "lead_field_proposals",
    "attachment_id",
    "crm_lead_attachments",
    async (org) => {
      const leadId = (await lead(org)).id;
      return insert("crm_lead_attachments", {
        organization_id: org,
        lead_id: leadId,
        field_key: "f",
        file_name: "f.pdf",
        storage_path: `${org}/leads/${leadId}/f/f.pdf`,
      });
    },
    async (org, id) =>
      insert("lead_field_proposals", {
        organization_id: org,
        lead_id: (await lead(org)).id,
        campo: `c${randomUUID().slice(0, 8)}`,
        expires_at: "2999-01-01",
        attachment_id: id,
      }),
  ),
  link(
    "webhook_sources",
    "default_stage_id",
    "crm_stages",
    async (org) => stage(org, await board(org)),
    async (org, id) =>
      insert("webhook_sources", {
        organization_id: org,
        name: "n",
        path_token: randomUUID(),
        default_pipeline_id: await board(org),
        default_stage_id: id,
      }),
  ),
];

/** The refusal with every id masked, or null when the write was accepted. */
async function refusal(
  write: () => Promise<unknown>,
): Promise<{ code: string; text: string } | null> {
  await db.query("savepoint attempt");
  try {
    await write();
    await db.query("release savepoint attempt");
    return null;
  } catch (e) {
    await db.query("rollback to savepoint attempt");
    const { code, message, detail } = e as { code?: string; message: string; detail?: string };
    return {
      code: code ?? "unknown",
      text: `${message} ${detail ?? ""}`.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID"),
    };
  }
}

async function checkLink(l: Link): Promise<void> {
  const [own, ownAgain, outside] = [await l.target(a), await l.target(a), await l.target(b)];
  const missing = randomUUID();

  let row = "";
  expect(
    await refusal(async () => (row = await l.referrer(a, own))),
    "own id on creation",
  ).toBeNull();
  const change = (target: string) =>
    db.query(`update public.${l.table} set ${l.column} = $1 where id = $2`, [target, row]);

  const created = await refusal(() => l.referrer(a, outside));
  expect(created?.code, "other organization on creation").toBe("23503");
  expect(await refusal(() => l.referrer(a, missing))).toEqual(created);

  const changed = await refusal(() => change(outside));
  expect(changed?.code, "other organization on change").toBe("23503");
  expect(await refusal(() => change(missing))).toEqual(changed);
  let stored: unknown[] = [];
  expect(
    await refusal(async () => {
      const sql = `update public.${l.table} set ${l.column} = $1 where id = $2 returning ${l.column} as link`;
      stored = (await db.query(sql, [ownAgain, row])).rows;
    }),
    "own id on change",
  ).toBeNull();
  expect(stored).toEqual([{ link: ownAgain }]);

  // Nothing of A points at B's row, so B removes it freely.
  const removed = await db.query(`delete from public.${l.targetTable} where id = $1`, [outside]);
  expect(removed.rowCount).toBe(1);
}

async function organization(): Promise<string> {
  const id = randomUUID();
  await db.query(
    "insert into organizations (id, slug, legal_name, display_name) values ($1, $2, 'Org', 'Org')",
    [id, `org-${id}`],
  );
  return id;
}

async function user(org: string, role: string): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id, email) values ($1, $2)", [
    id,
    `${id}@invariant.test`,
  ]);
  await db.query(
    "insert into user_organizations (user_id, organization_id, role, accepted_at) values ($1, $2, $3, now())",
    [id, org, role],
  );
  return id;
}

async function installModule(): Promise<void> {
  await db.query(
    "insert into auth.users (id, email) values ($1, 'platform-links@invariant.test')",
    [PLATFORM],
  );
  await db.query(
    "insert into platform_admins (user_id, granted_by, scope, mfa_required, reason) values ($1, $1, 'full', false, 'test')",
    [PLATFORM],
  );
  await db.query("set local role service_role");
  await db.query("select fn_modulo_instalar($1, $2, 'financeiro')", [PLATFORM, randomUUID()]);
  await db.query("reset role");
}

beforeEach(async () => {
  db = await pool.connect();
  await db.query("begin");
  a = await organization();
  b = await organization();
});
afterEach(async () => {
  await db.query("rollback");
  db.release();
});
afterAll(async () => {
  await pool.end();
});

describe("links stay inside one organization", () => {
  it.each(LINKS.map((l) => [`${l.table}.${l.column}`, l] as const))("%s", async (_name, l) => {
    await checkLink(l);
  });
});

describe.each(["already installed", "installed later"])(
  "money links with the financial module %s",
  (state) => {
    it.each(MONEY_LINKS.map((l) => [l.column, l] as const))("%s", async (_column, l) => {
      if (state === "already installed") await db.query("select fn_financeiro_provisionar()");
      else {
        // Data exists before the module arrives.
        await l.referrer(a, await l.target(a));
        await installModule();
      }
      await checkLink(l);
    });
  },
);

describe("one entry per template and month, inside each organization", () => {
  it("another organization's row does not take the month", async () => {
    const [mine, theirs] = [await template(a), await template(b)];
    const month = "2030-01-01";
    await legacy(() =>
      entry(a, { recurring_entry_id: theirs, entry_date: month, origin: "recurring" }),
    );

    expect(
      await refusal(() =>
        entry(a, { recurring_entry_id: mine, entry_date: month, origin: "recurring" }),
      ),
    ).toBeNull();
    const write = () =>
      entry(b, { recurring_entry_id: theirs, entry_date: month, origin: "recurring" });
    expect(await refusal(write)).toBeNull();
    expect((await refusal(write))?.code).toBe("23505");
  });
});

describe.each(["already installed", "installed later"])(
  "reversing a sale with the financial module %s",
  (state) => {
    async function sale(
      total: number,
    ): Promise<{ id: string; cash: string; original: string | null }> {
      if (state === "already installed") await db.query("select fn_financeiro_provisionar()");
      else await installModule();
      await db.query("alter table sales drop constraint sales_finalizada_tem_forma");
      const cash = await account(b);
      return legacy(async () => {
        const id = await insert("sales", {
          organization_id: b,
          number: 1,
          status: "finalized",
          total_cents: total,
        });
        const original = total
          ? await insert("financial_entries", {
              organization_id: b,
              account_id: cash,
              sale_id: id,
              direction: "in",
              amount_cents: total,
              origin: "sale",
              status: "paid",
              paid_at: new Date(),
            })
          : null;
        return { id, cash, original };
      });
    }

    async function reverse(saleId: string): Promise<Record<string, unknown>> {
      const managerOfB = await user(b, "manager");
      await db.query("savepoint reversal");
      try {
        await db.query("select set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ sub: managerOfB, role: "authenticated" }),
        ]);
        await db.query("set local role authenticated");
        const { rows } = await db.query("select fn_estornar_comanda($1, $2, 'test') as result", [
          b,
          saleId,
        ]);
        await db.query("reset role");
        await db.query("release savepoint reversal");
        return rows[0].result;
      } catch (e) {
        await db.query("rollback to savepoint reversal");
        throw e;
      }
    }

    const balance = async (cash: string) =>
      (
        await db.query(
          `select coalesce(sum(case direction when 'in' then amount_cents else -amount_cents end), 0)::int as n
           from financial_entries where organization_id = $1 and account_id = $2`,
          [b, cash],
        )
      ).rows[0].n as number;

    it("returns the money to the cash account", async () => {
      const s = await sale(9900);
      expect(await reverse(s.id)).toMatchObject({ estornada: true });
      expect(await balance(s.cash)).toBe(0);
    });

    it("still returns it when another organization holds a counter-entry", async () => {
      const s = await sale(9900);
      await legacy(() => entry(a, { reverses_entry_id: s.original, origin: "reversal" }));
      expect(await reverse(s.id)).toMatchObject({ estornada: true });
      expect(await balance(s.cash)).toBe(0);
    });

    it("fails and writes nothing when an entry would stay without its counter-entry", async () => {
      const s = await sale(9900);
      await db.query(`
      create function public.test_skip_counter_entry() returns trigger language plpgsql as $$
      begin return case when new.origin = 'reversal' then null else new end; end $$;
      create trigger zz_test_skip_counter_entry before insert on public.financial_entries
        for each row execute function public.test_skip_counter_entry();`);
      await expect(reverse(s.id)).rejects.toThrow("estorno_incompleto");
      const { rows } = await db.query("select reversed_at from sales where id = $1", [s.id]);
      expect(rows[0].reversed_at).toBeNull();
      expect(await balance(s.cash)).toBe(9900);
    });

    it.each([
      ["is not paid yet", { status: "pending", paid_at: null }],
      ["is in another currency", { currency: "USD" }],
      ["is in another cash account", { account_id: "other" }],
    ] as const)("returns the money when the stored counter-entry %s", async (_label, over) => {
      const s = await sale(9900);
      const other = await account(b);
      await legacy(() =>
        insert("financial_entries", {
          organization_id: b,
          account_id: s.cash,
          sale_id: s.id,
          direction: "out",
          amount_cents: 9900,
          origin: "reversal",
          status: "paid",
          paid_at: new Date(),
          reverses_entry_id: s.original,
          ...over,
          ...("account_id" in over ? { account_id: other } : {}),
        }),
      );
      expect(await reverse(s.id)).toMatchObject({ estornada: true });
      const { rows } = await db.query(
        `select count(*)::int as n from financial_entries
          where reverses_entry_id = $1 and status = 'paid' and currency = 'BRL' and account_id = $2 and direction = 'out'`,
        [s.original, s.cash],
      );
      expect(rows[0].n).toBe(1);
    });

    it("fails when a sale with a total has no entry of its own", async () => {
      const s = await sale(9900);
      await legacy(() =>
        db.query("update financial_entries set organization_id = $1 where id = $2", [a, s.original]),
      );
      await expect(reverse(s.id)).rejects.toThrow("estorno_incompleto");
    });

    it("reverses only the commissions of the organization's own items", async () => {
      const s = await sale(9900);
      const attendant = await user(b, "agent");
      const commission = (org: string) =>
        legacy(async () => {
          const item = await insert("sale_items", {
            organization_id: org,
            sale_id: s.id,
            description: "x",
            quantity: 1,
            unit_price_cents: 1,
            total_cents: 1,
          });
          return insert("commissions", {
            organization_id: b,
            sale_item_id: item,
            attendant_user_id: attendant,
            percent: 1,
            amount_cents: 1,
          });
        });
      const [own, outside] = [await commission(b), await commission(a)];
      expect(await reverse(s.id)).toMatchObject({ estornada: true });
      const { rows } = await db.query("select id from commissions where status = 'reversed'");
      expect(rows.map((r) => r.id)).toEqual([own]);
      expect(outside).not.toBe(own);
    });

    it("a sale with a zero total can still be reversed", async () => {
      const s = await sale(0);
      expect(await reverse(s.id)).toMatchObject({ estornada: true });
    });
  },
);

describe("SQL readers stay inside the row's organization", () => {
  it.each([
    ["own member", true],
    ["member row of another organization", false],
  ])("who answers a channel: %s", async (_label, own) => {
    const channelId = await channel(a);
    const routerId = await router(a, channelId, true);
    const agentId = await agent(a);
    const versionId = await version(a, await channel(a), {
      agent_id: agentId,
      status: "published",
      handoff_keywords: ["help"],
    });
    await db.query("update ai_agents set published_version_id = $1 where id = $2", [
      versionId,
      agentId,
    ]);
    await legacy(() => member(own ? a : b, routerId, agentId));

    expect(await haQuemAtendaASessao(db, a, channelId)).toBe(own);
    expect(await palavrasDeQuemPodeAtender(db, a, channelId, randomUUID())).toEqual(
      own ? ["help"] : [],
    );
  });

  it("flow outcomes name only the organization's flows", async () => {
    const [mine, theirs] = [await pointer(a), await pointer(b)];
    await enrollment(a, mine);
    await legacy(() => enrollment(a, theirs));
    const stats = await aggregateFollowupOutcomes(db as unknown as pg.Pool, a);
    expect(stats.map((s) => s.pointer_id)).toEqual([mine]);
  });

  it("the turn bridge reads only the events of the enrollment's organization", async () => {
    const id = await enrollment(a);
    const event = (org: string, node: string) =>
      insert("followup_enrollment_events", {
        organization_id: org,
        enrollment_id: id,
        node_id: node,
        event_type: "x",
      });
    await event(a, "own");
    await legacy(() => event(b, "outside"));
    const load = createPgAdminClient(db as unknown as pg.Pool).loadEnrollmentEvents as (
      enrollmentId: string,
      org: string,
    ) => Promise<Array<{ node_id: string }>>;
    expect((await load(id, a)).map((e) => e.node_id)).toEqual(["own"]);
  });
});
