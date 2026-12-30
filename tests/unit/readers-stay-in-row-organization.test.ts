// @vitest-environment node
/**
 * Server readers only use related rows of the same organization as the row they
 * start from. The double joins and filters like the data API does, so either a
 * filter in the query or a check in code satisfies these cases.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  inserted: [] as Array<{ table: string; row: Record<string, unknown> }>,
  updated: [] as Array<{ table: string; patch: Record<string, unknown>; reached: () => unknown[] }>,
  insertError: {} as Record<string, { code: string; message: string }>,
  send: vi.fn(),
  openConversation: vi.fn(),
  logError: vi.fn(),
  audit: vi.fn(async (_entry: { metadata?: unknown }) => undefined),
}));

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";

/** embed name to [column of the row, target table] */
const RELATIONS: Record<string, [string, string]> = {
  calendar_event_types: ["event_type_id", "calendar_event_types"],
  crm_lead_attachments: ["attachment_id", "crm_lead_attachments"],
  organizations: ["organization_id", "organizations"],
};

function db() {
  return {
    rpc: async () => ({ data: 0, error: null }),
    from(table: string) {
      let columns = "";
      let written: Row | null = null;
      let failed: { code: string; message: string } | null = null;
      const filters: Array<[string, (v: unknown) => boolean]> = [];
      const run = (): Row[] => {
        const embeds = [...columns.matchAll(/(?:(\w+):)?(\w+)((?:!\w+)*)\(/g)].map((m) => ({
          name: m[1] ?? m[2]!,
          inner: m[3]!.includes("!inner"),
        }));
        return (h.tables[table] ?? []).flatMap((source) => {
          const row: Row = { ...source };
          for (const e of embeds) {
            const relation = RELATIONS[e.name];
            if (!relation) continue;
            row[e.name] =
              (h.tables[relation[1]] ?? []).find((t) => t.id === source[relation[0]]) ?? null;
          }
          for (const [column, matches] of filters) {
            const [head, tail] = column.split(".");
            if (tail === undefined) {
              if (!matches(row[column])) return [];
            } else if (row[head!] && !matches((row[head!] as Row)[tail])) row[head!] = null;
          }
          return embeds.some((e) => e.inner && RELATIONS[e.name] && !row[e.name]) ? [] : [row];
        });
      };
      const q: Record<string, unknown> = {};
      const where = (column: string, matches: (v: unknown) => boolean) => (
        filters.push([column, matches]),
        q
      );
      q.select = (c?: string) => ((columns = c ?? ""), q);
      for (const m of ["order", "limit", "range", "or"]) q[m] = () => q;
      q.eq = (c: string, v: unknown) => where(c, (x) => x === v);
      q.neq = (c: string, v: unknown) => where(c, (x) => x !== v);
      q.is = (c: string, v: unknown) => where(c, (x) => (x ?? null) === v);
      q.in = (c: string, v: unknown[]) => where(c, (x) => v.includes(x));
      q.not = (c: string) => where(c, (x) => x != null);
      q.gt = (c: string, v: string) => where(c, (x) => String(x) > v);
      q.gte = (c: string, v: string) => where(c, (x) => String(x) >= v);
      q.lte = (c: string, v: string) => where(c, (x) => String(x) <= v);
      q.lt = (c: string, v: string) => where(c, (x) => String(x) < v);
      q.insert = (row: Row) => {
        failed = h.insertError[table] ?? null;
        written = row;
        if (!failed) h.inserted.push({ table, row });
        return q;
      };
      // An update answers with the rows its filters match.
      q.update = (patch: Row) => (h.updated.push({ table, patch, reached: () => run().map((r) => r.id) }), q);
      q.single = q.maybeSingle = async () => ({
        data: failed ? null : written ? { id: "new", ...written } : (run()[0] ?? null),
        error: failed,
      });
      q.then = (ok: (r: unknown) => unknown) =>
        Promise.resolve({ data: failed || written ? null : run(), error: failed }).then(ok);
      return q;
    },
  };
}

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => db() }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/logger", () => ({
  logger: { error: h.logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: h.send }));
vi.mock("@/lib/automation/start-conversation", () => ({ ensureConversation: h.openConversation }));
vi.mock("@/lib/automation/janela-do-canal", () => ({ adiarAteAJanelaAbrir: async () => null }));
vi.mock("@/lib/automation/throttle", () => ({
  espacarEnvio: async () => {},
  checkDailyLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({
    ok: true,
    organizationId: "aaaaaaaa-0000-4000-8000-000000000001",
    supabase: db(),
    idioma: "pt-BR",
  }),
  tetoDeEscritaDoToken: async () => null,
}));

const soon = () => new Date(Date.now() + 30 * 60_000).toISOString();
const eventType = (org: string, id: string, name: string): Row => ({
  id,
  organization_id: org,
  name,
  reminder_enabled: true,
  reminder_minutes_before: 60,
  reminder_extra_offsets_minutes: null,
  reminder_template_name: null,
  reminder_body: null,
  reminder_bodies: null,
  location_details: null,
});
const appointment = (org: string, id: string, typeId: string): Row => ({
  id,
  organization_id: org,
  event_type_id: typeId,
  contact_id: `contact-${id}`,
  conversation_id: null,
  title: id,
  status: "confirmed",
  authority: "local",
  service_block: false,
  starts_at: soon(),
  location_details: null,
  reminder_sent_offsets_minutes: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.inserted = [];
  h.insertError = {};
  h.openConversation.mockResolvedValue("conversation-1");
  h.send.mockResolvedValue({ id: "message-1", status: "queued" });
  h.tables = {
    organizations: [A, B].map((id) => ({
      id,
      status: "active",
      timezone: "America/Sao_Paulo",
      locale: "pt-BR",
    })),
    calendar_event_types: [
      eventType(A, "type-a", "Type of A"),
      eventType(B, "type-b", "Type of B"),
    ],
    calendar_appointments: [
      appointment(A, "own", "type-a"),
      appointment(A, "linked-outside", "type-b"),
      appointment(B, "other-own", "type-b"),
    ],
  };
});

describe("event type of an appointment", () => {
  it("reminder cron sends for each organization's own types only", async () => {
    h.tables.contacts = h.tables.calendar_appointments!.map((c) => ({
      id: c.contact_id,
      organization_id: c.organization_id,
      name: "Ana",
      phone_number: "+351900000000",
      is_blocked: false,
    }));
    h.tables.channel_sessions = [A, B].map((org) => ({
      id: `channel-${org}`,
      organization_id: org,
      provider: "waha",
      status: "WORKING",
      archived_at: null,
    }));
    const { GET } = await import("@/app/api/v1/cron/agenda-reminder/route");
    const res = await GET(new Request("http://localhost/x") as never);
    const { data } = await res.json();
    expect(data, JSON.stringify(data)).toMatchObject({ enviados: 2 });
    const contacts = JSON.stringify(h.openConversation.mock.calls.map((c) => c.slice(1)));
    expect(contacts).toContain("contact-own");
    expect(contacts).toContain("contact-other-own");
    expect(contacts).not.toContain("contact-linked-outside");
  });

  it("agenda list names only the organization's types", async () => {
    const { listaAgendamentos } = await import("@/lib/agenda/consulta");
    const list = await listaAgendamentos(db() as never, A, {
      de: new Date().toISOString(),
      ate: new Date(Date.now() + 86_400_000).toISOString(),
      limite: 10,
    } as never);
    expect(JSON.stringify(list)).toContain("Type of A");
    expect(JSON.stringify(list)).not.toContain("Type of B");
  });

  it("contact facts name only the organization's types", async () => {
    h.tables.calendar_appointments!.forEach((c) => (c.contact_id = "contact-1"));
    const { carregarFatosDoContato } = await import("@/lib/automation/fatos-do-contato");
    const facts = await carregarFatosDoContato(db() as never, A, "contact-1");
    expect(facts.horarios?.map((x) => x.tipo).filter(Boolean)).toEqual(["Type of A"]);
  });

  it("owner reminder takes its offsets from the organization's types", async () => {
    const { createSupabaseLembreteAoDonoDb } = await import("@/lib/agenda/lembrete-ao-dono");
    const rows = await createSupabaseLembreteAoDonoDb(db() as never).compromissosALembrar(
      A,
      new Date(),
      new Date(Date.now() + 86_400_000),
    );
    expect(rows.map((r) => r.id)).toEqual(["own"]);
  });
});

it("timeline names only agents of the organization", async () => {
  h.tables.ai_agents = [
    { id: "agent-a", organization_id: A, name: "Agent of A" },
    { id: "agent-b", organization_id: B, name: "Agent of B" },
  ];
  const { comNomeDoAtor } = await import("@/lib/leads/timeline-query");
  const view = await comNomeDoAtor(db() as never, A, [
    { id: "1", actor_agent_id: "agent-a", performed_by_user_id: null },
    { id: "2", actor_agent_id: "agent-b", performed_by_user_id: null },
  ] as never);
  expect(JSON.stringify(view)).toContain("Agent of A");
  expect(JSON.stringify(view)).not.toContain("Agent of B");
});

describe("silent channel notice", () => {
  beforeEach(() => {
    h.tables.channel_sessions = [A, B].map((org) => ({
      id: `channel-${org}`,
      organization_id: org,
      status: "WORKING",
      archived_at: null,
      last_status_change_at: "2020-01-01T00:00:00Z",
      metadata: { ai_gate: "allowlist" },
    }));
  });
  const router = (org: string, channelOrg: string): Row => ({
    organization_id: org,
    channel_session_id: `channel-${channelOrg}`,
    is_active: false,
  });
  async function notices(): Promise<Record<string, string>> {
    const { GET } = await import("@/app/api/v1/cron/canal-mudo-watcher/route");
    await GET(new NextRequest("http://localhost/x"));
    return Object.fromEntries(
      h.inserted.map((i) => [String(i.row.organization_id), String(i.row.body)]),
    );
  }

  it("counts only routers of the channel's organization", async () => {
    h.tables.ai_routers = [router(B, A), router(B, B)];
    const body = await notices();
    expect(body[A]).toContain("Nenhum agente publicado atende este canal");
    expect(body[B]).toContain("O roteador deste canal está inativo");
  });

  it("counts only agent versions of the channel's organization", async () => {
    h.tables.ai_agent_versions = [A, B].map((channelOrg) => ({
      id: `version-${channelOrg}`,
      organization_id: B,
      agent_id: `agent-${channelOrg}`,
      channel_session_id: `channel-${channelOrg}`,
      status: "published",
    }));
    h.tables.ai_agents = [A, B].map((channelOrg) => ({
      id: `agent-${channelOrg}`,
      organization_id: B,
      archived_at: null,
      paused_at: "2020-01-01T00:00:00Z",
      published_version_id: `version-${channelOrg}`,
    }));
    const body = await notices();
    expect(body[A]).toContain("Nenhum agente publicado atende este canal");
    expect(body[B]).toContain("está pausado");
  });
});

it("flow notice reads only the graph of the pointer's organization", async () => {
  const fixedText = { nodes: [{ type: "action", config: { mode: "template" } }] };
  h.tables.followup_flow_versions = [{ id: "graph-b", organization_id: B, graph: fixedText }];
  h.tables.followup_flow_pointers = [A, B].map((org) => ({
    id: `pointer-${org}`,
    organization_id: org,
    name: "Flow",
    status: "active",
    trigger_config: { kind: "silence" },
    active_version_id: "graph-b",
  }));
  const { GET } = await import("@/app/api/v1/cron/followup-sem-agente/route");
  await GET(new NextRequest("http://localhost/x"));
  expect(h.inserted.map((i) => i.row.organization_id)).toEqual([A]);
});

it("sequence engine reads only the enrollment events of its organization", async () => {
  h.tables.followup_enrollment_events = [
    { enrollment_id: "e1", organization_id: A, node_id: "own", event_type: "x", payload: null },
    { enrollment_id: "e1", organization_id: B, node_id: "outside", event_type: "x", payload: null },
  ];
  const { createSupabaseAdminClient } = await import("@/lib/followup/engine");
  const load = createSupabaseAdminClient(db() as never).loadEnrollmentEvents as (
    id: string,
    org: string,
  ) => Promise<Array<{ node_id: string | null }>>;
  expect((await load("e1", A)).map((e) => e.node_id)).toEqual(["own"]);
});

it("field proposals show only attachments of the organization", async () => {
  h.tables.crm_leads = [{ id: "lead-a", organization_id: A, pipeline_id: null, custom_fields: {} }];
  h.tables.crm_lead_attachments = [
    { id: "file-a", organization_id: A, file_name: "own.pdf" },
    { id: "file-b", organization_id: B, file_name: "outside.pdf" },
  ];
  h.tables.lead_field_proposals = ["file-a", "file-b"].map((file) => ({
    id: `proposal-${file}`,
    organization_id: A,
    lead_id: "lead-a",
    status: "pending",
    campo: file,
    attachment_id: file,
    expires_at: "2999-01-01T00:00:00Z",
  }));
  const { GET } = await import("@/app/api/v1/leads/[id]/field-proposals/route");
  const res = await GET(new NextRequest("http://localhost/x"), {
    params: Promise.resolve({ id: "lead-a" }),
  });
  const { data } = (await res.json()) as {
    data: { propostas: Array<{ documento: { nome: string } | null }> };
  };
  expect(data.propostas.map((p) => p.documento?.nome ?? null)).toEqual(["own.pdf", null]);
});

it("recurring cron counts an existing entry only when it belongs to the same organization", async () => {
  const today = new Date();
  const month = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, "0")}-01`;
  h.tables.recurring_entries = [A, B].map((org) => ({
    id: `template-${org}`,
    organization_id: org,
    account_id: "account",
    direction: "out",
    amount_cents: 100,
    currency: "BRL",
    name: "Rent",
    day_of_month: 1,
    ends_on: null,
    is_active: true,
  }));
  h.tables.financial_entries = [
    { id: "own", organization_id: A, recurring_entry_id: `template-${A}`, entry_date: month },
    { id: "outside", organization_id: A, recurring_entry_id: `template-${B}`, entry_date: month },
  ];
  h.insertError.financial_entries = { code: "23505", message: "duplicate key" };
  const notice = (created_at: string) => ({
    id: "notice", organization_id: B, kind: "other", ref_kind: "money_repair", ref_id: `template-${B}`, status: "open", created_at,
  });
  h.tables.agent_inbox_items = [notice("2020-01-31T00:00:00Z")];
  const { GET } = await import("@/app/api/v1/cron/recurring-entries/route");
  const res = await GET(new NextRequest("http://localhost/x"));
  expect((await res.json()).data).toMatchObject({ gerados: 0, ja_existiam: 1, falharam: 1 });
  expect(h.logError).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ organization_id: B }),
  );
  // Writing the notice is a change of its own, even when no entry was created.
  expect(h.audit.mock.calls.map(([entry]) => entry.metadata)).toEqual([
    { gerados: 0, ja_existiam: 1, falharam: 1, avisos_gravados: 1, avisos_fechados: 0 },
  ]);
  // Only the organization whose entry was not created is told, and once.
  expect(h.inserted.filter((i) => i.table === "agent_inbox_items").map((i) => [i.row.organization_id, i.row.ref_id])).toEqual([
    [B, `template-${B}`],
  ]);
  // It says to look before adding by hand.
  const body = String(h.inserted.find((i) => i.table === "agent_inbox_items")!.row.body);
  expect(body.indexOf("confira em Faturamento")).toBeGreaterThan(0);
  expect(body.indexOf("se ainda faltar, lance-o à mão")).toBeGreaterThan(body.indexOf("confira em Faturamento"));

  // The notice of this month is not repeated by the next daily run, even after somebody closed it.
  h.tables.agent_inbox_items = [{ ...notice(`${month}T08:00:00Z`), status: "resolved" }];
  expect((await GET(new NextRequest("http://localhost/x"))).status).toBe(200);
  expect(h.inserted.filter((i) => i.table === "agent_inbox_items")).toHaveLength(1);
  expect(h.audit).toHaveBeenCalledTimes(1);

  // Once the entry is created, or found, the notice of this month is closed and an older one stays.
  const both = h.tables.recurring_entries!;
  for (const org of [B, A]) {
    h.insertError = org === B ? {} : { financial_entries: { code: "23505", message: "duplicate key" } };
    h.updated.length = 0;
    h.tables.recurring_entries = both.filter((r) => r.organization_id === org);
    const of = (id: string, at: string) => ({ ...notice(at), id, organization_id: org, ref_id: `template-${org}` });
    const now = `${month}T08:00:00Z`;
    h.tables.agent_inbox_items = [
      of("older", "2020-01-31T00:00:00Z"),
      of("current", now),
      { ...of("another organization", now), organization_id: org === A ? B : A },
      { ...of("another template", now), ref_id: "template-x" },
      { ...of("another subject", now), ref_kind: "contact" },
      { ...of("closed before", now), status: "resolved" },
    ];
    h.audit.mockClear();
    await GET(new NextRequest("http://localhost/x"));
    const closed = h.updated.filter((u) => u.table === "agent_inbox_items");
    expect(closed.map((u) => [u.patch.status, u.reached()])).toEqual([["resolved", ["current"]]]);
    // Closing a notice is a change of its own, with or without a new entry.
    expect(h.audit.mock.calls.map(([entry]) => entry.metadata)).toEqual([
      { gerados: org === B ? 1 : 0, ja_existiam: org === A ? 1 : 0, falharam: 0, avisos_gravados: 0, avisos_fechados: 1 },
    ]);
  }
  h.tables.recurring_entries = both.filter((r) => r.organization_id === B);
  h.tables.agent_inbox_items = [];

  // A run that could tell nobody is a failed run.
  h.insertError.agent_inbox_items = { code: "XX000", message: "down" };
  expect((await GET(new NextRequest("http://localhost/x"))).status).toBe(500);
});
