/**
 * A call that fails before the bridge exists: the database does not answer, or there is no voice
 * agent. The customer hears the notice and not only the cut, and the team is told when the database
 * answers. Runs through the real wiring of `index.ts`; the database double keeps its rows, so "one
 * handover" is counted and not supposed.
 */
import net from "node:net";
import { basename } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Outage = "refuses" | "throws" | "hangs" | "never answers that query" | "loses the answer" | "hangs and loses the answer";

/** The database repeats the value it refused: nothing of this may reach the log. */
const PRIVATE = vi.hoisted(() => "Key (phone)=(+351900000000) COMPANY RULES");
const db = vi.hoisted(() => ({
  /** What the database does to a query; `null` answers it. */
  outage: (_table: string, _op: string, _status?: unknown): Outage | null => null,
  tables: {} as Record<string, Row[]>,
  queries: 0,
  /** Queries stuck in a database that hangs: it runs them when it comes back. */
  stuck: [] as Array<() => void>,
}));
const agents = vi.hoisted(() => ({
  active: null as Row | null,
  whenSearched: () => undefined as void,
  contact: null as Row | null,
  contactFails: false,
}));
/** The recordings in the repository. In memory: reading the disk does not follow the clock of the test. */
const recordings = vi.hoisted(() => new Set<string>());
const read = vi.hoisted(() => [] as string[]);
const ari = vi.hoisted(() => ({ hangup: vi.fn(), variable: vi.fn(), dialplan: vi.fn() }));
const lead = vi.hoisted(() => vi.fn(async (_admin: unknown, _lead: Record<string, unknown>) => ({ criado: true })));

vi.mock("node:fs/promises", () => {
  const readFile = async (path: string) => {
    if (!recordings.has(basename(path))) throw new Error("ENOENT");
    read.push(basename(path));
    return Buffer.alloc(1_600, 0x20); // a constant sample, which the tones never are: `heard()` tells them apart
  };
  return { readFile, default: { readFile } };
});
vi.mock("ws", async () => ({ default: (await import("./fake-realtime-provider")).FakeRealtimeProvider }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const query = (table: string) => {
      let op = "select";
      let values: Row = {};
      const filters: Array<(row: Row) => boolean> = [];
      const apply = () => {
        const rows = (db.tables[table] ??= []);
        if (op === "insert") {
          if (rows.some((row) => values.id !== undefined && row.id === values.id)) {
            return { data: null, error: { code: "23505", message: "duplicate key" } };
          }
          rows.push(values);
          return { data: [values], error: null };
        }
        const found = rows.filter((row) => filters.every((f) => f(row)));
        // `updated_at` moves at every update, as `fn_set_updated_at` does.
        if (op === "update") for (const row of found) Object.assign(row, values, { updated_at: new Date().toISOString() });
        return { data: found.map((row) => ({ ...row })), error: null };
      };
      const run = async (one: boolean, required: boolean): Promise<unknown> => {
        db.queries += 1;
        const outage = db.outage(table, op, values.status);
        if (outage?.startsWith("hangs")) await new Promise<void>((resolve) => db.stuck.push(resolve));
        if (outage === "never answers that query") return new Promise(() => undefined);
        if (outage === "throws") throw new Error(PRIVATE);
        const result = outage === "refuses" ? null : apply();
        if (!result || outage?.endsWith("loses the answer")) return { data: null, error: { code: "57P01", message: PRIVATE, details: PRIVATE, hint: PRIVATE } };
        if (!one || result.error) return result;
        const row = result.data?.[0] ?? null;
        return { data: row, error: !row && required ? { code: "PGRST116", message: "no rows" } : null };
      };
      const self: Record<string, unknown> = {
        insert: (row: Row) => ((op = "insert"), (values = row), self),
        update: (row: Row) => ((op = "update"), (values = row), self),
        eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), self),
        in: (column: string, list: unknown[]) => (filters.push((row) => list.includes(row[column])), self),
        single: () => run(true, true),
        maybeSingle: () => run(true, false),
        then: (ok: (r: unknown) => unknown, no?: (e: unknown) => unknown) => run(false, false).then(ok, no),
      };
      for (const same of ["select", "not", "order", "limit"]) self[same] = () => self;
      return self;
    };
    return {
      from: query,
      rpc: (_name: string, { p_number }: { p_number: string }) => (query("phone_numbers").eq as (c: string, v: unknown) => unknown)("number", p_number),
    };
  },
}));
vi.mock("@/lib/voip/ariClient", () => ({
  connectAriEvents: () => undefined,
  hangupChannel: ari.hangup,
  setChannelVariable: ari.variable,
  continueDialplan: ari.dialplan,
}));
vi.mock("@/lib/voip/resolve-caller", () => ({
  resolveOrCreateCallerContact: async () => {
    if (agents.contactFails) throw Object.assign(new Error(PRIVATE), { details: PRIVATE });
    return agents.contact;
  },
}));
vi.mock("@/lib/leads/nascimento-do-lead", () => ({ garantirLeadDaConversa: lead }));
// Like the real one, it answers `null` both without an agent and when the reading fails.
vi.mock("@/lib/ai/agents", () => ({
  getActiveVoiceAgent: async () => (agents.whenSearched(), agents.active),
  getVoiceAgentById: async () => null,
}));
vi.mock("@/lib/ai/knowledge/busca", () => ({ buscarConhecimento: vi.fn(), resolverAcervoDoAgente: async () => [] }));
vi.mock("@/lib/ai/usage/registrar-chamada", () => ({ registrarChamadaDeIa: vi.fn(async () => undefined) }));

import { CUSTOMER_NUMBER, FakeLine, FakeRealtimeProvider, logged } from "./fake-realtime-provider";
import { uuidDoAudioSocketDeEntrada } from "./canal-de-entrada";
import { handleAudioSocketConnection, handleChannelDestroyed, handleStasisStart } from "./index";

const SERVER = "Causa: O servidor não respondeu como esperado.";
const NO_AGENT = "Causa: Nenhum agente publicado atende este canal. Publique uma versão do agente em IA › Agentes.";
const HOUR = 3_600_000;
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const items = () => db.tables.agent_inbox_items ?? [];
const calls = () => db.tables.voice_calls ?? [];
/** The whole database, or one operation of it, stops answering. */
const stop = (outage: Outage, where = /./) => {
  db.outage = (table, op, status = "") => (where.test(`${table}:${op}:${String(status)}`) ? outage : null);
};
const recover = () => {
  db.outage = () => null;
  for (const run of db.stuck.splice(0)) run();
};

let line: FakeLine;
let sessions: number;
let calling = 0;

/** The telephone line reaches the worker; `ms` is how long the test watches it. */
async function answer(uuid: string, ms = 12_000) {
  line = new FakeLine();
  void handleAudioSocketConnection(line as never, uuid, Buffer.alloc(0));
  await pass(ms);
}

function ringing(row: Row = {}): string {
  const uuid = `uuid-${++calling}`;
  db.tables.voice_calls = [
    { id: "call-1", organization_id: "org-1", contact_id: "contact-1", asterisk_channel_id: uuid, status: "ringing", direction: "inbound", handled_by: null, ...row },
  ];
  return uuid;
}

function hearsOnlyTheNotice() {
  expect(line.heard()).toEqual(["notice"]);
  expect(line.hungUp).toBe(true);
  expect(FakeRealtimeProvider.last).toBe(sessions); // the paid session was never opened
}

const oneHandover = (cause: string, more: Row = {}) =>
  expect(items()).toEqual([
    expect.objectContaining({
      organization_id: "org-1",
      kind: "handoff",
      severity: "critical",
      body: expect.stringContaining(cause),
      ref_kind: "contact",
      ref_id: "contact-1",
      ...more,
    }),
  ]);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  recover();
  db.tables = {
    organizations: [{ id: "org-1", status: "active", locale: "pt-BR", settings: {} }],
    phone_numbers: [{ number: "351210000000", is_active: true, organization_id: "org-1", default_ai_agent_id: null }],
  };
  Object.assign(agents, {
    active: { id: "agent-1", systemPrompt: "COMPANY RULES", voice: "marin", voiceSpeed: 1, apiKey: "k" },
    contact: { id: "contact-1", is_blocked: false, is_personal: false },
    contactFails: false,
    whenSearched: () => undefined,
  });
  recordings.clear();
  read.length = 0;
  sessions = FakeRealtimeProvider.last as never;
  for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterEach(() => {
  line?.emit("close");
  const written = logged();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const secret of [CUSTOMER_NUMBER, "351210000000", "COMPANY RULES"]) expect(written).not.toContain(secret);
});

describe("the database stops when the line reaches the worker", () => {
  it.each(["refuses", "throws", "hangs", "never answers that query"] as const)("it %s: notice, then the cut; one handover when it answers", async (how) => {
    const uuid = ringing();
    stop(how);
    await answer(uuid);
    hearsOnlyTheNotice();
    await pass(3 * HOUR);
    expect(items()).toEqual([]);

    recover();
    await pass(2 * 60_000);
    oneHandover(SERVER);
    await pass(HOUR);
    expect(items()).toHaveLength(1);
  });

  it.each([
    ["the state of the company", () => stop("refuses", /^organizations/)],
    ["the company, with an exception", () => stop("throws", /^organizations/)],
    ["the search for the agent", () => Object.assign(agents, { active: null, whenSearched: () => stop("refuses") })],
    ["the claim of the call", () => stop("refuses", /^voice_calls:update/)],
  ])("it stops at %s: the same notice, with the true cause", async (_, breaks) => {
    const uuid = ringing();
    breaks();
    await answer(uuid);
    agents.whenSearched = () => undefined;
    hearsOnlyTheNotice();
    recover();
    await pass(2 * 60_000);
    oneHandover(SERVER);
  });

  it("a claim that was written and whose answer was lost does not leave the call as answered", async () => {
    const uuid = ringing();
    stop("loses the answer", /^voice_calls:update/);
    await answer(uuid, 0);
    recover();
    await pass(2 * 60_000);
    hearsOnlyTheNotice();
    oneHandover(SERVER);
    expect(calls()[0]).toMatchObject({ status: "ended", end_reason: "timeout", answered_at: null });
  });

  /** The nth update of the call fails as told; the others, and every other query, are answered. */
  const updatesFail = (...how: Array<Outage | null>) => {
    let updates = 0;
    db.outage = (table, op) => (table === "voice_calls" && op === "update" ? (how[updates++] ?? null) : null);
  };
  const lostCalls = () => (db.tables.event_log ?? []).filter((e) => e.event_type === "voice_call.missed");

  it("undoing that claim fails too, once: it is tried again, and the team is told once", async () => {
    const uuid = ringing();
    updatesFail("loses the answer", "refuses");
    await answer(uuid);
    await pass(2 * 60_000);
    hearsOnlyTheNotice();
    expect(calls()[0]).toMatchObject({ status: "ended", end_reason: "timeout", answered_at: null });
    expect(lostCalls()).toHaveLength(1);
    oneHandover(SERVER);
  });

  it.each(["hangs", "hangs and loses the answer"] as const)("the claim that %s lands after the deadline and undoing it fails once: the call is not left as answered", async (how) => {
    const uuid = ringing();
    updatesFail(how, "refuses");
    await answer(uuid);
    for (const run of db.stuck.splice(0)) run();
    await pass(2 * 60_000);
    hearsOnlyTheNotice();
    expect(calls()[0]).toMatchObject({ status: "ended", end_reason: "timeout", answered_at: null });
    expect(lostCalls()).toHaveLength(1);
    oneHandover(SERVER);
  });

  it("the end of an answered call fails once: it is written later, with what was said", async () => {
    const uuid = ringing();
    await answer(uuid, 100);
    await FakeRealtimeProvider.last.open();
    FakeRealtimeProvider.last.confirm();
    FakeRealtimeProvider.last.emitEvent({ type: "response.output_audio_transcript.done", transcript: "Bom dia" });
    updatesFail("refuses");
    line.emit("close");
    await pass(2 * 60_000);
    expect(calls()[0]).toMatchObject({
      status: "ended",
      end_reason: "user_ended",
      transcript: [expect.objectContaining({ speaker: "agent", text: "Bom dia" })],
    });
  });

  it("the bridge itself cannot start: the same notice, and the call is not left as answered", async () => {
    vi.stubEnv("VOICE_REALTIME_BASE_URL", "http://not-accepted.example.com");
    await answer(ringing());
    vi.unstubAllEnvs();
    hearsOnlyTheNotice();
    oneHandover(SERVER);
    expect(calls()[0]).toMatchObject({ status: "ended", end_reason: "timeout", answered_at: null });
  });

  it("a handover that was written and whose answer was lost is not written twice", async () => {
    const uuid = ringing();
    agents.active = null;
    stop("loses the answer", /^agent_inbox_items/);
    await answer(uuid);
    recover();
    await pass(2 * 60_000);
    expect(items()).toHaveLength(1);
    const { queries } = db;
    await pass(HOUR);
    expect(db.queries).toBe(queries);
  });

  it("declined by the team meanwhile: nothing to hand over", async () => {
    const uuid = ringing();
    stop("refuses");
    await answer(uuid);
    Object.assign(calls()[0]!, { status: "ended", end_reason: "declined" });
    recover();
    await pass(HOUR);
    expect(items()).toEqual([]);
  });

  it("closed as unanswered meanwhile: the team is still told", async () => {
    const uuid = ringing();
    stop("refuses");
    await answer(uuid);
    Object.assign(calls()[0]!, { status: "ended", end_reason: "timeout" });
    recover();
    await pass(HOUR);
    oneHandover(SERVER);
  });

  it("the customer hangs up during the notice: nothing more is written to the line, the team is told", async () => {
    const uuid = ringing();
    stop("refuses");
    await answer(uuid, 500);
    line.destroyed = true;
    const write = vi.spyOn(line, "write");
    await pass(5_000);
    expect(write).not.toHaveBeenCalled();
    recover();
    await pass(2 * 60_000);
    oneHandover(SERVER);
  });

  it("a database that never comes back is not asked for ever", async () => {
    const uuid = ringing();
    stop("refuses");
    await answer(uuid);
    await pass(25 * HOUR);
    expect(console.error).toHaveBeenLastCalledWith(expect.stringContaining("given up"));
    const { queries } = db;
    await pass(HOUR);
    expect(db.queries).toBe(queries);
  });
});

describe("the customer hangs up while the call is being answered", () => {
  it.each([
    ["before the claim is sent", /^organizations/],
    ["with the claim on its way", /^voice_calls:update/],
  ])("%s: the call does not stay as answered, and the paid session is not opened", async (_, where) => {
    const uuid = ringing();
    stop("hangs", where);
    await answer(uuid, 1_000);
    line.destroyed = true;
    line.emit("close");
    recover();
    await pass(2 * 60_000);
    expect(calls()[0]).toMatchObject({ status: "ended", end_reason: "timeout", answered_at: null });
    expect(FakeRealtimeProvider.last).toBe(sessions);
    expect(items()).toEqual([]);
  });
});

describe("a worker starts, and the database says there are calls in progress", () => {
  /** One more process of the worker, started as in production. The database is the same for all. */
  async function startWorker() {
    for (const [name, value] of Object.entries({ VITEST: "", VITEST_WORKER_ID: "", NODE_ENV: "development" })) vi.stubEnv(name, value);
    for (const name of ["ARI_URL", "ARI_WS_URL", "ARI_USERNAME", "ARI_PASSWORD", "OPENAI_API_KEY"]) vi.stubEnv(name, "x");
    vi.spyOn(net, "createServer").mockReturnValue({ listen: () => undefined } as never);
    vi.resetModules();
    const worker = await import("./index");
    vi.unstubAllEnvs();
    return worker;
  }
  const LAST_SIGN = "2026-12-23T10:00:00.123456+00:00";
  const abandoned = (id: string, row: Row = {}): Row => ({
    id, organization_id: "org-1", provider: "sip", handled_by: "ai", status: "connected", updated_at: LAST_SIGN, ...row,
  });
  const statusOf = (id: string) => calls().find((row) => row.id === id)?.status;

  it("closes what a stopped worker left, and nothing else: another worker's call goes on to its own end", async () => {
    const uuid = ringing({ provider: "sip" });
    const other = await startWorker();
    line = new FakeLine();
    void other.handleAudioSocketConnection(line as never, uuid, Buffer.alloc(0));
    await pass(100);
    await FakeRealtimeProvider.last.open();
    FakeRealtimeProvider.last.confirm();
    calls().push(
      abandoned("abandoned"),
      abandoned("of another company", { organization_id: "org-2" }),
      abandoned("whatsapp", { provider: "wacalls" }),
      abandoned("a person's", { handled_by: "human" }),
      abandoned("ringing", { status: "ringing" }),
    );

    await startWorker();
    await pass(5 * 60_000);
    for (const id of ["abandoned", "of another company"]) {
      expect(calls().find((row) => row.id === id)).toMatchObject({ status: "ended", end_reason: "failed", ended_at: LAST_SIGN });
    }
    expect(["whatsapp", "a person's", "ringing"].map(statusOf)).toEqual(["connected", "connected", "ringing"]);
    expect(calls()[0]).toMatchObject({ id: "call-1", status: "connected" });

    // Closed by somebody else, a renewal does not open it again.
    Object.assign(calls()[0]!, { status: "ended" });
    await pass(2 * 60_000);
    expect(statusOf("call-1")).toBe("ended");
    line.emit("close");
    await pass(100);
    expect(calls()[0]).toMatchObject({ status: "ended", end_reason: "user_ended" });
  });

  it.each([
    ["stopping during the wait", /./, 1, 119],
    ["stopping beyond the wait", /./, 1, 181],
    // Readable, and refusing every write: nobody can renew, and the reads say nothing of it.
    ["refusing only the writes during the wait", /:update/, 1, 119],
  ])("the database %s does not close another worker's call", async (_, where, from, to) => {
    const uuid = ringing({ provider: "sip" });
    const other = await startWorker();
    line = new FakeLine();
    void other.handleAudioSocketConnection(line as never, uuid, Buffer.alloc(0));
    await pass(100);
    await FakeRealtimeProvider.last.open();
    FakeRealtimeProvider.last.confirm();
    // Out of step with the renewals of the other worker.
    await pass(7_000);
    calls().push(abandoned("abandoned"));
    await startWorker();
    await pass(from * 1_000);
    stop("refuses", where);
    await pass((to - from) * 1_000);
    recover();
    const seen = new Set<unknown>();
    for (let second = 0; second < 300; second++) {
      await pass(1_000);
      seen.add(statusOf("call-1"));
    }
    expect([...seen]).toEqual(["connected"]);
    expect(statusOf("abandoned")).toBe("ended");
  });

  it.each([
    ["at the start", /./],
    ["while it waits", /^voice_calls:update/],
    ["when it closes them", /:ended$/],
  ])("with the database stopped %s, it closes them when it is back", async (_, where) => {
    db.tables.voice_calls = [abandoned("abandoned")];
    stop("refuses", where);
    await startWorker();
    await pass(HOUR);
    expect(statusOf("abandoned")).toBe("connected");
    recover();
    await pass(10 * 60_000);
    expect(statusOf("abandoned")).toBe("ended");
  });

  it("a call that ends while its closing is on its way keeps its own end", async () => {
    db.tables.voice_calls = [abandoned("abandoned")];
    await startWorker();
    stop("hangs", /:ended$/);
    await pass(2 * 60_000 + 1_000);
    expect(db.stuck).toHaveLength(1);
    const end = { status: "ended", end_reason: "user_ended", updated_at: "2026-12-23T10:05:00+00:00" };
    Object.assign(calls()[0]!, end);
    recover();
    await pass(10 * 60_000);
    expect(calls()[0]).toMatchObject(end);
  });
});

describe("no voice agent", () => {
  it("the customer hears the notice, and the team is told at once what is missing", async () => {
    agents.active = null;
    await answer(ringing());
    hearsOnlyTheNotice();
    oneHandover(NO_AGENT);
  });

  it("the notice comes at the speed of speech, with no silence in between", async () => {
    agents.active = null;
    const uuid = ringing();
    await answer(uuid, 100);
    const write = vi.spyOn(line, "write");
    await pass(1_000);
    expect(write).toHaveBeenCalledTimes(50); // the tones last 990 ms: two frames of the gap at most
    const silent = write.mock.calls.filter(([frame]) => (frame as Buffer).subarray(3).every((byte) => byte === 0));
    expect(silent.length).toBeLessThan(8);
  });

  it("a recorded phrase is played in the language of the company", async () => {
    recordings.add("es.ulaw").add("en.ulaw").add("pt-BR.ulaw");
    db.tables.organizations![0]!.locale = "es";
    agents.active = null;
    await answer(ringing());
    expect(line.heard()).toEqual(["ai"]); // one constant sample: the recording, not the tones
    expect(line.hungUp).toBe(true);
    expect(read).toEqual(["es.ulaw"]);
  });

  it.each([
    ["before the bridge", () => void (agents.active = null)],
    ["after it", () => undefined],
  ])("the call fails %s: a regional code counts as its language, and an unknown language is told by the tones", async (_, arrange) => {
    recordings.add("es.ulaw").add("en.ulaw").add("pt-BR.ulaw");
    arrange();
    const hears = async (locale: string | null) => {
      read.length = 0;
      db.tables.organizations![0]!.locale = locale;
      await answer(ringing(), 100);
      if (agents.active) FakeRealtimeProvider.last.emit("close");
      await pass(12_000);
      expect(line.hungUp).toBe(true);
      return [...line.heard(), ...read];
    };
    expect(await hears("es-AR")).toEqual(["ai", "es.ulaw"]);
    // The team reads it in the same language.
    expect(items()).toEqual([expect.objectContaining({ title: "La IA no pudo continuar una llamada — devuelva la llamada al cliente" })]);
    expect(await hears(null)).toEqual(["notice"]);
    expect(await hears("de-DE")).toEqual(["notice"]);
  });

  it.each([
    ["from the start", /./],
    ["after the call was read", /^organizations/],
  ])("with the database stopped %s nobody knows the language: tones, never a phrase in another one", async (_, where) => {
    recordings.add("es.ulaw").add("en.ulaw").add("pt-BR.ulaw");
    stop("refuses", where);
    await answer(ringing());
    hearsOnlyTheNotice();
  });
});

describe("endings that stay as they were", () => {
  it.each([
    ["declined on the screen", { status: "ended", end_reason: "declined" }, "active"],
    ["company suspended", {}, "suspended"],
  ])("%s: the line drops at once, with no notice and no handover", async (_, row, status) => {
    db.tables.organizations![0]!.status = status;
    await answer(ringing(row), 100);
    expect(line.heard()).toEqual([]);
    expect(line.hungUp).toBe(true);
    await pass(HOUR);
    expect(items()).toEqual([]);
  });

  it("a line that belongs to no call hears the tones, and nobody is told", async () => {
    await answer("uuid-of-nobody");
    hearsOnlyTheNotice();
    await pass(HOUR);
    expect(items()).toEqual([]);
  });
});

describe("the database is already stopped when the call comes in", () => {
  const CHANNEL = "1789081888.7";
  const uuid = uuidDoAudioSocketDeEntrada(CHANNEL);
  const incoming = (exten = "351210000000") =>
    handleStasisStart({
      type: "StasisStart",
      channel: { id: CHANNEL, dialplan: { exten }, caller: { number: CUSTOMER_NUMBER, name: "Client" } },
    });
  afterEach(() => handleChannelDestroyed({ type: "ChannelDestroyed", channel: { id: CHANNEL } }));

  it.each([
    ["refuses everything", "refuses", /./],
    ["throws on everything", "throws", /./],
    ["hangs", "hangs", /./],
    ["does not answer", "never answers that query", /./],
    ["does not take the new call", "refuses", /^voice_calls:insert/],
  ] as const)("it %s: the call is answered with the notice, and registered and handed over later", async (_, how, where) => {
    const receivedAt = new Date().toISOString();
    stop(how, where);
    void incoming();
    await pass(10_000);
    expect(ari.hangup).not.toHaveBeenCalled();
    expect(ari.variable).toHaveBeenCalledWith(CHANNEL, "AUDIOSOCKET_UUID", uuid);
    expect(ari.dialplan).toHaveBeenCalledOnce();

    await answer(uuid, 3_000); // no second wait for the database
    hearsOnlyTheNotice();
    expect(items()).toEqual([]);

    recover();
    await pass(2 * 60_000);
    oneHandover(SERVER);
    expect(calls()).toEqual([
      expect.objectContaining({
        organization_id: "org-1",
        contact_id: "contact-1",
        peer_phone: "+351900000000",
        asterisk_channel_id: uuid,
        status: "ended",
        end_reason: "failed",
        started_at: receivedAt,
      }),
    ]);
    expect(lead.mock.calls[0]![1]).toMatchObject({ organizationId: "org-1", contactId: "contact-1" });
    await pass(HOUR);
    expect(items()).toHaveLength(1);
    expect(calls()).toHaveLength(1);
  });

  const callerGivesUp = () => void handleChannelDestroyed({ type: "ChannelDestroyed", channel: { id: CHANNEL } });
  const closedAsLost = () => {
    expect(calls()).toEqual([expect.objectContaining({ asterisk_channel_id: uuid, status: "ended" })]);
    expect((db.tables.event_log ?? []).filter((e) => e.event_type === "voice_call.missed").length).toBeLessThan(2);
  };

  it.each([
    ["1 s", 1_000],
    ["11 s, after it was given up", 11_000],
  ])("the caller gives up after %s, with the row still on its way: it does not stay ringing", async (_, ms) => {
    stop("hangs", /^voice_calls:insert/);
    void incoming();
    await pass(ms);
    callerGivesUp();
    await pass(100);
    recover();
    await pass(2 * 60_000);
    closedAsLost();
  });

  it("the database stops while it rings, and the caller gives up: it does not stay ringing", async () => {
    await incoming();
    expect(calls()[0]).toMatchObject({ status: "ringing" });
    stop("refuses");
    callerGivesUp();
    await pass(1_000);
    recover();
    await pass(2 * 60_000);
    closedAsLost();
    expect(db.tables.event_log).toHaveLength(1);
  });

  it("the same on a line with a single number, which does not say which one was dialled", async () => {
    stop("refuses");
    await incoming("s");
    expect(ari.hangup).not.toHaveBeenCalled();
    recover();
    await answer(uuid);
    hearsOnlyTheNotice();
    oneHandover(SERVER);
  });

  it("the call was written and the answer was lost: still one call and one handover", async () => {
    stop("loses the answer", /^voice_calls:insert/);
    await incoming();
    recover();
    await answer(uuid);
    hearsOnlyTheNotice();
    await pass(HOUR);
    expect(calls()).toHaveLength(1);
    oneHandover(SERVER);
  });

  it("the call is written late, when it was already given up: still one call and one handover", async () => {
    stop("hangs", /^voice_calls:insert/);
    void incoming();
    await pass(10_000);
    await answer(uuid);
    hearsOnlyTheNotice();
    recover();
    await pass(HOUR);
    expect(calls()).toHaveLength(1);
    oneHandover(SERVER);
  });

  it("given up while it was being looked up, it does not start ringing when the database is back", async () => {
    stop("hangs", /^phone_numbers/);
    void incoming();
    await pass(10_000);
    expect(logged()).toContain("code=ETIMEDOUT");
    recover();
    await pass(HOUR);
    expect(calls()).toEqual([expect.objectContaining({ status: "ended" })]);
  });

  it.each([
    ["is not created", async () => ({ criado: false, motivo: "off" }) as never],
    ["fails", async () => Promise.reject(new Error(PRIVATE))],
  ])("the lead %s: the AI answers, and the log names the call and not the caller", async (_, outcome) => {
    lead.mockImplementationOnce(outcome);
    await incoming();
    expect(logged()).toContain(calls()[0]!.id);
    await answer(uuid, 100);
    expect(FakeRealtimeProvider.last).not.toBe(sessions);
  });

  it("the caller cannot be looked up while the call comes in: it is answered, and the log names the line", async () => {
    agents.contactFails = true;
    await incoming();
    expect(logged()).toContain(CHANNEL);
    expect(calls()).toHaveLength(1);
  });

  it("only the lead takes too long: the call is registered, and the AI answers it", async () => {
    lead.mockImplementationOnce(() => new Promise(() => undefined));
    void incoming();
    await pass(10_000);
    expect(ari.dialplan).toHaveBeenCalledOnce();
    await answer(uuid, 100);
    expect(FakeRealtimeProvider.last).not.toBe(sessions);
    expect(items()).toEqual([]);
  });

  it("the caller cannot be looked up later either: it waits, instead of a handover without the customer", async () => {
    stop("refuses");
    agents.contactFails = true;
    await incoming();
    recover();
    await pass(5 * 60_000);
    expect(items()).toEqual([]);
    agents.contactFails = false;
    await pass(2 * 60_000);
    oneHandover(SERVER);
  });

  it.each([
    ["the number belongs to nobody", () => (db.tables.phone_numbers = [])],
    ["the company is suspended", () => (db.tables.organizations![0]!.status = "suspended")],
    ["the caller is blocked", () => (agents.contact = { id: "contact-1", is_blocked: true })],
  ])("found out later that %s: no handover, and it stops asking", async (_, change) => {
    stop("refuses");
    await incoming();
    change();
    recover();
    await pass(2 * 60_000);
    expect(items()).toEqual([]);
    const { queries } = db;
    await pass(HOUR);
    expect(db.queries).toBe(queries);
  });

  it("a refused caller is not answered, even if the hang-up fails", async () => {
    agents.contact = { id: "contact-1", is_blocked: true };
    ari.hangup.mockRejectedValueOnce(new Error("ARI 500"));
    await incoming().catch(() => undefined);
    expect(ari.dialplan).not.toHaveBeenCalled();
    await pass(HOUR);
    expect(items()).toEqual([]);
  });

  it("with the database answering, a number that belongs to nobody is hung up as before", async () => {
    await incoming("000");
    expect(ari.hangup).toHaveBeenCalledOnce();
    expect(ari.dialplan).not.toHaveBeenCalled();
  });

  it("the caller gives up before the line reaches the worker: the next call of that channel is answered", async () => {
    stop("refuses");
    await incoming();
    recover();
    await handleChannelDestroyed({ type: "ChannelDestroyed", channel: { id: CHANNEL } });
    db.tables.voice_calls = [];
    ringing({ asterisk_channel_id: uuid });
    await answer(uuid, 100);
    expect(FakeRealtimeProvider.last).not.toBe(sessions);
  });
});
