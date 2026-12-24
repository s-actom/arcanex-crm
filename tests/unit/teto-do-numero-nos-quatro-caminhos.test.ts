/**
 * One number, one daily cap, four senders: automation, API token, AI agent and campaign.
 * Running at the same time with the cap two messages away, exactly two leave; a send that
 * fails gives its slot back. The database side of the count is proven in
 * `tests/invariants/daily-send-slot-is-taken-in-one-step.test.ts`.
 */
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  pool: null as unknown,
  sent: [] as string[],
  channelFails: false,
  /** A channel call takes time: every other sender reads the ledger meanwhile. */
  network: () => new Promise<void>((done) => setTimeout(done, 50)),
}));

vi.mock("@/lib/logger", () => ({ logger: { info: () => {}, warn: () => {}, error: () => {} } }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => world.pool }));
vi.mock("@/lib/atendimento/origem", () => ({
  beginServiceAtOrigin: async () => ({ conversation_id: "conv-campaign" }),
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({
  sendMessageHandler: async () => {
    await world.network();
    if (world.channelFails) return { id: "m-failed", status: "failed" };
    world.sent.push("campaign");
    return { id: "m-campaign", status: "sent" };
  },
}));

import { runBeforeSend } from "@/lib/agent-engine/guardrails/before-send";
import { checkDailyLimit } from "@/lib/automation/throttle";
import { fecharVaga } from "@/lib/automation/vaga-do-teto";
import { rodarUmaRodadaDeCampanha } from "@/lib/campanhas/rodada";
import { depsDoRitmo, registrarEnvioPorToken, segurarEnvioPorToken } from "@/lib/messaging/ritmo-do-envio-por-token";

const NOW = new Date("2026-10-20T14:00:00.000Z"); // Tuesday, 11h in São Paulo
const ORG = "org-1";
const SESSION = "session-1";
const CAP = 10;

type Row = Record<string, unknown>;
let ledger: Row[] = [];
let ids = 0;
const row = (id: string, sentAt: string): Row => ({
  id,
  organization_id: ORG,
  channel_session_id: SESSION,
  sent_at: sentAt,
  resposta: false,
});

/** `fn_reservar_envio`: count and insert with nothing in between. */
function takeSlot(cap: number, howMany = 1, lot: string | null = null): string | null {
  const wanted = Array.from({ length: howMany }, (_, n) => (lot ? `${lot}:${n + 1}` : `slot-${++ids}`));
  if (ledger.filter((l) => !wanted.includes(l.id as string)).length + howMany > cap) return null;
  for (const id of wanted) ledger.push(row(id, NOW.toISOString()));
  return wanted[0]!;
}

/** The `pg` side, with the one transaction rule that matters: a delete shows to others on commit. */
function fakePool() {
  function session() {
    let open = false;
    let gone: string[] = [];
    const query = async (sql: string, p: unknown[] = []): Promise<{ rows: unknown[] }> => {
      await Promise.resolve();
      if (sql === "begin") open = true;
      else if (sql === "commit") {
        ledger = ledger.filter((l) => !gone.includes(l.id as string));
        gone = [];
        open = false;
      } else if (sql === "rollback") {
        gone = [];
        open = false;
      } else if (sql.includes("fn_reservar_envio")) {
        return { rows: [{ vaga: takeSlot(p[3] as number, p[4] as number, p[5] as string | null) }] };
      } else if (sql.includes("delete from pacing_ledger") && sql.includes("generate_series")) {
        const [, lot, from, to] = p as [string, string, number, number];
        const drop = Array.from({ length: to - from + 1 }, (_, n) => `${lot}:${from + n}`);
        ledger = ledger.filter((l) => !drop.includes(l.id as string));
      } else if (sql.includes("delete from pacing_ledger")) {
        if (open) gone.push(p[1] as string);
        else ledger = ledger.filter((l) => l.id !== p[1]);
      } else if (sql.includes("insert into pacing_ledger")) {
        ledger.push(row(`rec-${++ids}`, NOW.toISOString()));
      } else if (sql.includes("as abordagens_today")) {
        const n = String(ledger.filter((l) => !gone.includes(l.id as string)).length);
        return { rows: [{ last_sent_at: null, sent_today: n, abordagens_today: n }] };
      }
      return { rows: [] };
    };
    return { query, release: () => {} };
  }
  return { connect: async () => session(), query: session().query } as unknown as pg.Pool;
}

/** PostgREST in memory, with the methods these four paths use. */
function fakeAdmin(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: Array<(l: Row) => boolean> = [];
    let patch: Row | null = null;
    let remove = false;
    const run = () => {
      const source = table === "pacing_ledger" ? ledger : (tables[table] ?? []);
      const found = source.filter((l) => filters.every((f) => f(l)));
      if (patch) for (const l of found) Object.assign(l, patch);
      if (remove) ledger = ledger.filter((l) => !found.includes(l));
      return { data: found, error: null, count: found.length };
    };
    const b: Record<string, unknown> = new Proxy(
      {},
      {
        get(_t, k) {
          if (k === "then") return (ok: (v: unknown) => unknown) => Promise.resolve(run()).then(ok);
          if (k === "maybeSingle") return async () => ({ data: run().data[0] ?? null, error: null });
          if (k === "update") return (v: Row) => ((patch = v), b);
          if (k === "delete") return () => ((remove = true), b);
          if (k === "insert")
            return async (v: Row) => {
              if (table === "pacing_ledger") ledger.push({ id: `ins-${++ids}`, resposta: false, ...v });
              return { error: null };
            };
          if (k === "eq")
            return (c: string, v: unknown) => (filters.push((l) => !(c in l) || l[c] === v), b);
          if (k === "in") return (c: string, v: unknown[]) => (filters.push((l) => v.includes(l[c])), b);
          if (k === "gte") return (c: string, v: string) => (filters.push((l) => String(l[c] ?? "") >= v), b);
          return () => b;
        },
      },
    );
    return b;
  };
  const rpc = async (_fn: string, a: Row) => ({ data: takeSlot(a.p_teto as number), error: null });
  return { from, rpc } as never;
}

function tables(): Record<string, Row[]> {
  return {
    channel_sessions: [{ id: SESSION, organization_id: ORG, provider: "waha", status: "WORKING", daily_message_limit: CAP }],
    campaigns: [
      {
        id: "camp", organization_id: ORG, channel_session_id: SESSION, name: "camp", message_body: "oi",
        content_version: 1, intervalo_segundos: null, janela_inicio_hora: null, janela_fim_hora: null,
        teto_diario: null, teto_horario: null, status: "running", started_at: "2026-10-20T11:00:00.000Z",
        organizations: { status: "active" },
      },
    ],
    campaign_recipients: [
      {
        id: "r1", campaign_id: "camp", status: "pending", sent_at: null, contact_id: "ana",
        recipient_address: null, rendered_body: null,
        contacts: { id: "ana", name: "Ana", display_name: null, phone_number: "+5581999990000", is_blocked: false, is_personal: false, is_anonymized: false, consent: null },
      },
    ],
  };
}

const admin = () => fakeAdmin(tables());

/** Each sender runs its own path and returns once it either sent or was held. */
const senders = {
  automation: async () => {
    const a = admin();
    const slot = await checkDailyLimit(a, ORG, SESSION, { reservar: true });
    if (!slot.allowed) return;
    await world.network();
    if (!world.channelFails) world.sent.push("automation");
    await fecharVaga(a, ORG, SESSION, slot, !world.channelFails);
  },
  token: async () => {
    const pace = await depsDoRitmo(admin());
    const input = { organizationId: ORG, channelSessionId: SESSION, requestId: "r" };
    const held = await segurarEnvioPorToken(pace, input).catch(() => null);
    if (!held) return;
    await world.network();
    if (!world.channelFails) world.sent.push("token");
    await registrarEnvioPorToken(pace, ORG, held, world.channelFails ? "failed" : "sent");
  },
  agent: async () => {
    await runBeforeSend({
      pool: world.pool as pg.Pool,
      log: { info: () => {}, warn: () => {}, error: () => {} } as never,
      tenantId: ORG,
      leadId: "lead",
      jobId: "job",
      channelSessionId: SESSION,
      body: "Oi! Posso ajudar?",
      optedOutThisTurn: false,
      crmDailyLimit: CAP,
      disclosureMode: "inject",
      now: NOW,
      rng: () => 0,
      sleep: async () => {},
      send: async () => {
        await world.network();
        if (world.channelFails) throw new Error("channel down");
        world.sent.push("agent");
        return { kind: "sent", idempotencyKey: "k", messageId: "m" };
      },
    }).catch(() => {});
  },
  campaign: async () => {
    await rodarUmaRodadaDeCampanha(admin(), NOW);
  },
};

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => vi.useRealTimers());
beforeEach(() => {
  world.pool = fakePool();
  world.sent = [];
  world.channelFails = false;
  ledger = Array.from({ length: CAP - 2 }, (_, n) => row(`old-${n}`, "2026-10-20T11:00:00.000Z"));
});

describe("campaign that loses the last slot to another sender", () => {
  it("puts the recipient back in the queue, not as a failure", async () => {
    const t = tables();
    const pool = world.pool as unknown as { query: (sql: string, p?: unknown[]) => Promise<{ rows: unknown[] }> };
    const answer = pool.query;
    pool.query = async (sql, p) => (sql.includes("fn_reservar_envio") ? { rows: [{ vaga: null }] } : answer(sql, p));
    await rodarUmaRodadaDeCampanha(fakeAdmin(t), NOW);
    expect(world.sent).toEqual([]);
    expect(t.campaign_recipients![0]).toMatchObject({ status: "pending", sending_at: null });
  });
});

describe("the number's daily cap, whoever sends", () => {
  it.each(Object.keys(senders) as (keyof typeof senders)[])("%s sends when there is room", async (name) => {
    await senders[name]();
    expect(world.sent).toEqual([name]);
    expect(ledger).toHaveLength(CAP - 1);
  });

  it.each(Object.keys(senders) as (keyof typeof senders)[])(
    "%s gives the slot back when the send fails",
    async (name) => {
      world.channelFails = true;
      await senders[name]();
      expect(world.sent).toEqual([]);
      expect(ledger).toHaveLength(CAP - 2);
    },
  );

  it("all four at once with two slots left: exactly two leave", async () => {
    await Promise.all(Object.values(senders).map((send) => send()));
    expect(world.sent).toHaveLength(2);
    expect(ledger).toHaveLength(CAP);
  });

  // Whoever goes first holds its slot while the channel answers: the others must see it.
  it.each(Object.keys(senders) as (keyof typeof senders)[])(
    "the other three arriving while %s sends: still exactly two",
    async (first) => {
      const late = (send: () => Promise<void>) => new Promise<void>((done) => setTimeout(done, 20)).then(send);
      const others = (Object.keys(senders) as (keyof typeof senders)[]).filter((n) => n !== first);
      await Promise.all([senders[first](), ...others.map((n) => late(senders[n]))]);
      expect(world.sent).toHaveLength(2);
      expect(ledger).toHaveLength(CAP);
    },
  );
});
