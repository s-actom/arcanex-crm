/**
 * One warm-up rule for every sender: without an activation date, the day the channel was
 * created counts. A token send that answers a customer is not held by the daily cap.
 * The `pg` loader of the same rule is proven in `tests/invariants/warm-up-without-a-date.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: () => {}, warn: () => {}, error: () => {} } }));

import { checkDailyLimit } from "@/lib/automation/throttle";
import { avaliarRitmoDaConversa } from "@/lib/messaging/ritmo-de-conversas-novas";
import { depsDoRitmo, registrarEnvioPorToken, segurarEnvioPorToken } from "@/lib/messaging/ritmo-do-envio-por-token";

type Row = Record<string, unknown>;
const ORG = "org-1";
const SESSION = "session-1";
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

let tables: Record<string, Row[]>;

function admin() {
  const from = (table: string) => {
    const filters: Array<(l: Row) => boolean> = [];
    const found = () => (tables[table] ?? []).filter((l) => filters.every((f) => f(l)));
    const b: Record<string, unknown> = new Proxy(
      {},
      {
        get(_t, k) {
          if (k === "then") return (ok: (v: unknown) => unknown) => ok({ data: found(), error: null, count: found().length });
          if (k === "maybeSingle") return async () => ({ data: found()[0] ?? null, error: null });
          if (k === "insert") return async (v: Row) => (tables[table]!.push({ resposta: false, ...v }), { error: null });
          if (k === "eq") return (c: string, v: unknown) => (filters.push((l) => !(c in l) || l[c] === v), b);
          if (k === "gte") return (c: string, v: string) => (filters.push((l) => String(l[c] ?? "") >= v), b);
          return () => b;
        },
      },
    );
    return b;
  };
  const rpc = async (_fn: string, a: Row) => {
    const used = tables.pacing_ledger!.filter((l) => !l.resposta).length;
    if (used >= (a.p_teto as number)) return { data: null, error: null };
    tables.pacing_ledger!.push({ id: `slot-${used}`, resposta: false, sent_at: new Date().toISOString() });
    return { data: `slot-${used}`, error: null };
  };
  return { from, rpc } as never;
}

function channel(createdAt: string, sentToday: number, lastInboundAt: string | null = null) {
  tables = {
    channel_sessions: [{ id: SESSION, organization_id: ORG, provider: "waha", daily_message_limit: null, created_at: createdAt }],
    channel_knobs: [],
    conversations: [
      { id: "conv", organization_id: ORG, channel_session_id: SESSION, last_inbound_at: lastInboundAt, channel_sessions: { provider: "waha" } },
    ],
    pacing_ledger: Array.from({ length: sentToday }, () => ({ sent_at: new Date().toISOString(), resposta: false })),
  };
}

const automation = async () => (await checkDailyLimit(admin(), ORG, SESSION, { reservar: true })).allowed;
async function token(entry: { conversationId: string } | { channelSessionId: string }) {
  const pace = await depsDoRitmo(admin());
  const held = await segurarEnvioPorToken(pace, { organizationId: ORG, requestId: "r", ...entry }).catch(() => null);
  if (held) await registrarEnvioPorToken(pace, ORG, held, "sent");
  return held !== null;
}

beforeEach(() => vi.useRealTimers());

describe("warm-up of a number without an activation date", () => {
  it("is over for a channel created a year ago", async () => {
    channel(hoursAgo(24 * 365), 25);
    expect(await automation()).toBe(true);
    expect(await token({ channelSessionId: SESSION })).toBe(true);
  });

  it("stops every sender at the same count on a channel created today", async () => {
    channel(hoursAgo(0), 20);
    expect(await automation()).toBe(false);
    expect(await token({ channelSessionId: SESSION })).toBe(false);
  });
});

describe("token send with the daily cap used up", () => {
  it("answers a customer who wrote in the last 24 hours, without spending the cap", async () => {
    channel(hoursAgo(0), 20, hoursAgo(1));
    expect(await token({ conversationId: "conv" })).toBe(true);
    expect(tables.pacing_ledger!.at(-1)).toMatchObject({ resposta: true });
  });

  it("holds a message to someone who has not written", async () => {
    channel(hoursAgo(0), 20, null);
    expect(await token({ conversationId: "conv" })).toBe(false);
    channel(hoursAgo(0), 20, hoursAgo(25));
    expect(await token({ conversationId: "conv" })).toBe(false);
  });
});

describe("the new-conversations warning uses the same age", () => {
  it.each([
    [24 * 365, true],
    [1, false],
  ])("channel created %i hours ago without settings: warmed up = %s", async (hours, warmed) => {
    const ritmo = await avaliarRitmoDaConversa(
      {
        lerCanalDaConversa: async () => ({ channelSessionId: SESSION, provider: "waha", criadoEm: hoursAgo(hours) }),
        lerKnobsDaConexao: async () => null,
        contar: async () => 0,
        agora: () => new Date(),
      },
      { organizationId: ORG, conversationId: "conv" },
    );
    expect(ritmo?.aquecido).toBe(warmed);
  });
});
