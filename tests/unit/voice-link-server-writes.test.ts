// @vitest-environment node
/**
 * The voice session link columns are written with the server client, always
 * scoped to the organization of the signed-in admin. The event bridge delivers
 * an event only when its session id resolves to exactly one channel.
 */
import type pg from "pg";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { despacharEventoWacalls } from "@/lib/wacalls/events-bridge";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const LINK = ["wacalls_session_id", "wacalls_jid", "wacalls_paired_at"];

type Row = Record<string, unknown>;
interface Write {
  client: "session" | "server";
  table: string;
  payload: Row;
  filters: Array<[string, unknown]>;
}
const h = vi.hoisted(() => ({
  channels: [] as Record<string, unknown>[],
  writes: [] as unknown[],
  listSessions: vi.fn(),
  createSession: vi.fn(),
  deleteSession: vi.fn(),
  logoutSession: vi.fn(),
}));

function client(kind: "session" | "server") {
  return {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      let write: Write | null = null;
      let updated = false;
      const rows = () =>
        table === "channel_sessions" ? h.channels.filter((r) => filters.every(([c, v]) => (r[c] ?? null) === v)) : [];
      const q: Record<string, unknown> = {};
      for (const m of ["select", "in", "contains", "order", "limit", "neq", "not"]) q[m] = () => q;
      q.eq = q.is = (c: string, v: unknown) => (filters.push([c, v]), q);
      q.update = (payload: Row) => ((updated = table === "channel_sessions"), (q.insert as (p: Row) => unknown)(payload));
      q.insert = q.upsert = (payload: Row) => {
        write = { client: kind, table, payload, filters };
        h.writes.push(write);
        return q;
      };
      q.single = q.maybeSingle = async () => ({
        // An update answers with the row it reached, if any; an insert or an upsert with the new one.
        data: !write ? (rows()[0] ?? null) : updated && !rows()[0] ? null : { id: "channel-new", enabled: false, ...write.payload },
        error: null,
      });
      q.then = (ok: (r: unknown) => unknown) => ok({ data: write ? [] : rows(), error: null });
      return q;
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client("session") }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => client("server") }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: "admin", idioma: "pt-BR" },
    org: { orgId: "11111111-1111-4111-8111-111111111111", role: "admin" },
  }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/voice/guarda", () => ({ exigirVozLigada: async () => null, lerEscolhaDaOrg: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/wacalls/client", async (original) => ({
  ...(await original<object>()),
  getWacallsClient: () => h,
}));

const channel = (org: string, over: Row = {}): Row => ({
  id: `channel-${org}`,
  organization_id: org,
  provider: "wacalls",
  wacalls_session_id: `voice-${org}`,
  wacalls_paired_at: null,
  archived_at: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.writes = [];
  h.listSessions.mockResolvedValue([]);
  h.createSession.mockResolvedValue({ id: "voice-new" });
  h.logoutSession.mockResolvedValue(undefined);
});

function expectServerWritesForOwnOrganization(): void {
  const writes = (h.writes as Write[]).filter(
    (w) => w.table === "channel_sessions" && LINK.some((c) => c in w.payload),
  );
  expect(writes.length).toBeGreaterThan(0);
  for (const w of writes) {
    expect(w.client).toBe("server");
    if ("organization_id" in w.payload) expect(w.payload.organization_id).toBe(ORG);
    else expect(w.filters).toContainEqual(["organization_id", ORG]);
    expect(JSON.stringify(w)).not.toContain(OTHER);
  }
}

async function pair(): Promise<Response> {
  const { POST } = await import("@/app/api/v1/voice/sessions/pair/route");
  return POST(
    new Request("http://localhost/x", { method: "POST", body: JSON.stringify({ organization_id: OTHER }) }),
  );
}

describe("pairing writes the link with the server client", () => {
  const paired = { id: "voice-live", name: `org_${ORG}`, jid: "j@x", state: "open", paired: true };

  it.each([
    ["a first channel", [], [], 200],
    ["an existing unpaired channel", [channel(ORG)], [], 200],
    ["a channel already paired in the service", [channel(ORG)], [paired], 409],
    ["a paired session with no channel yet", [], [paired], 409],
  ] as const)("%s", async (_label, own, sessions, status) => {
    h.channels = [...own, channel(OTHER)];
    h.listSessions.mockResolvedValue([...sessions]);
    expect((await pair()).status).toBe(status);
    expectServerWritesForOwnOrganization();
  });
});

describe("disconnecting clears the link with the server client", () => {
  beforeEach(() => {
    h.channels = [channel(ORG, { wacalls_paired_at: "2030-01-01T00:00:00Z" }), channel(OTHER)];
  });

  it("through DELETE /voice/sessions", async () => {
    const { DELETE } = await import("@/app/api/v1/voice/sessions/route");
    expect((await DELETE()).status).toBe(200);
    expect(h.logoutSession).toHaveBeenCalledExactlyOnceWith(`voice-${ORG}`);
    expectServerWritesForOwnOrganization();
  });

  it("finds by name the session of a connection that has no stored id", async () => {
    h.channels = [channel(ORG, { wacalls_session_id: null, status: "STOPPED" }), channel(OTHER)];
    h.listSessions.mockResolvedValue([
      { id: "voice-other", name: `org_${OTHER}` },
      { id: "voice-own", name: `org_${ORG}` },
      { id: "voice-own-2", name: `org_${ORG}` },
    ]);
    const { DELETE } = await import("@/app/api/v1/voice/sessions/route");
    expect((await DELETE()).status).toBe(200);
    expect(h.logoutSession.mock.calls).toEqual([["voice-own"], ["voice-own-2"]]);
    expectServerWritesForOwnOrganization();
  });

  it.each([
    ["it had no session and was paired again", null, { wacalls_session_id: "voice-new" }],
    ["its session was replaced", `voice-${ORG}`, { wacalls_session_id: "voice-new" }],
    ["it was archived by another request", `voice-${ORG}`, { archived_at: "2030-01-01T00:00:00Z" }],
  ])("does not answer as disconnected when, meanwhile, %s", async (_label, stored, now) => {
    h.channels = [channel(ORG, { wacalls_session_id: stored })];
    const change = async () => {
      h.channels = [channel(ORG, now)];
      return [];
    };
    h.listSessions.mockImplementation(change);
    h.logoutSession.mockImplementation(change);
    const { DELETE } = await import("@/app/api/v1/voice/sessions/route");
    expect((await DELETE()).status).toBe(502);
  });

  it("does not answer as disconnected when the service cannot be read", async () => {
    h.channels = [channel(ORG, { wacalls_session_id: null, status: "STOPPED" })];
    h.listSessions.mockRejectedValue(new Error("wacalls_500"));
    const { DELETE } = await import("@/app/api/v1/voice/sessions/route");
    expect((await DELETE()).status).toBe(502);
    expect(h.writes).toEqual([]);
  });

  it("through turning voice off", async () => {
    const { PUT } = await import("@/app/api/v1/voice/opt-in/route");
    const res = await PUT(
      new NextRequest("http://localhost/x", { method: "PUT", body: JSON.stringify({ enabled: false }) }),
    );
    expect(res.status).toBe(200);
    expect(h.logoutSession).toHaveBeenCalledExactlyOnceWith(`voice-${ORG}`);
    expectServerWritesForOwnOrganization();
  });
});

describe("the event bridge delivers only to a single matching channel", () => {
  async function deliver(rows: Array<{ id: string; organization_id: string }>): Promise<unknown[][]> {
    const query = vi.fn(async (text: string) => ({
      rows: text.includes("from channel_sessions") ? rows.slice(0, Number(/limit (\d+)/.exec(text)?.[1] ?? rows.length)) : [],
    }));
    await despacharEventoWacalls(
      { query } as unknown as pg.Pool,
      new Map(),
      JSON.stringify({ type: "incoming", sessionId: "voice-x", id: "call-1", peer: "351900000000@x" }),
      { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );
    return query.mock.calls.slice(1) as unknown[][];
  }

  it("one channel: the call is recorded for its organization", async () => {
    const calls = await deliver([{ id: "c-a", organization_id: ORG }]);
    expect(calls).toHaveLength(1);
    expect((calls[0]![1] as unknown[]).slice(0, 2)).toEqual([ORG, "c-a"]);
  });

  it.each([
    ["a new call is not recorded", { type: "incoming", id: "call-1", peer: "351900000000@x" }, []],
    ["the end of its call is", { type: "call-ended", id: "call-1", reason: "x", endedAt: 1 }, [[ORG, "call-1"]]],
  ])("a connection that was turned off: %s", async (_label, event, expected) => {
    const query = vi.fn(async (_text: string, _values?: unknown[]) => ({ rows: [] }));
    await despacharEventoWacalls(
      { query } as unknown as pg.Pool,
      new Map([["voice-x", { channelSessionId: "c-a", organizationId: ORG }]]),
      JSON.stringify({ sessionId: "voice-x", ...event }),
      { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );
    const written = query.mock.calls.filter((c) => /(?:insert into|update) voice_calls/.test(c[0]));
    expect(written.map((c) => c[1]!.slice(0, 2))).toEqual(expected);
    // A call that is not stored for the organization changes nothing else.
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["paired", { paired: true, state: "paired" }, 1],
    ["logged out", { paired: false, state: "logged_out" }, 2],
  ])("a change of state (%s) reaches only a live row that holds the session", async (_label, event, updates) => {
    const query = vi.fn(async (text: string, _values?: unknown[]) => ({
      rows: text.includes("select id, organization_id") ? [{ id: "c-a", organization_id: ORG }] : [],
      rowCount: 0,
    }));
    await despacharEventoWacalls(
      { query } as unknown as pg.Pool,
      new Map(),
      JSON.stringify({ type: "auth-state", sessionId: "voice-x", ...event }),
      { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );
    const written = query.mock.calls.filter((c) => c[0].includes("update channel_sessions"));
    expect(written).toHaveLength(updates);
    for (const [text, values] of written) {
      expect(text).toMatch(/wacalls_session_id = \$\d and (?:c\.)?archived_at is null/);
      expect(values).toContain("voice-x");
    }
  });

  it("a session that moved to another channel is recorded there, not where it was before", async () => {
    const query = vi.fn(async (text: string) => ({
      rows: text.includes("from channel_sessions") ? [{ id: "c-b", organization_id: OTHER }] : [],
    }));
    await despacharEventoWacalls(
      { query } as unknown as pg.Pool,
      new Map([["voice-x", { channelSessionId: "c-a", organizationId: ORG }]]),
      JSON.stringify({ type: "incoming", sessionId: "voice-x", id: "call-1", peer: "351900000000@x" }),
      { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );
    const written = (query.mock.calls as unknown as unknown[][]).filter((c) => String(c[0]).includes("insert into voice_calls"));
    expect(written.map((c) => (c[1] as unknown[]).slice(0, 2))).toEqual([[OTHER, "c-b"]]);
  });

  it("two channels: nothing is recorded for either", async () => {
    expect(
      await deliver([
        { id: "c-a", organization_id: ORG },
        { id: "c-b", organization_id: OTHER },
      ]),
    ).toEqual([]);
  });
});
