/**
 * Once the AI is stopped, the conversation must end up in the queue and flagged in
 * the Central: on the first attempt, and on a repeated call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";

const CONV = "44444444-4444-4444-8444-444444444444";
const ORG = "22222222-2222-4222-8222-222222222222";
const CONTACT = "66666666-6666-4666-8666-666666666666";

const m = vi.hoisted(() => ({
  assertBoundary: vi.fn(async () => {}),
  guardEffect: vi.fn(async () => {}),
  decide: vi.fn(),
}));

let conversation: Record<string, unknown> = {};
let inboxItem: Record<string, unknown> | null = null;
let inboxError: { message: string } | null = null;
let writes: Array<{ table: string; type: "insert" | "update"; payload: Record<string, unknown> }> = [];

vi.mock("@/lib/atendimento/origem", () => ({ assertServiceBoundarySupabase: m.assertBoundary }));
vi.mock("@/lib/atendimento/fronteira-server", () => ({ guardServiceEffect: m.guardEffect }));
vi.mock("@/lib/ai/handoff/aviso-ao-lead", () => ({ avisarLeadDoCrm: vi.fn(async () => ({ avisado: true })) }));
vi.mock("@/lib/ai/elegibilidade/consulta-supabase", () => ({
  decidirElegibilidadeDaConversaViaSupabase: m.decide,
}));
vi.mock("@/lib/escalacao/destino-do-handoff", () => ({
  entregarAoDonoDoHandoff: vi.fn(async () => ({ entregue: false, motivo: "sem_configuracao", descartes: [] })),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(), isServiceRoleConfigured: () => false }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      let inserting = false;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chain: any = {
        select: () => chain,
        update: (payload: Record<string, unknown>) => {
          writes.push({ table, type: "update", payload });
          return chain;
        },
        insert: (payload: Record<string, unknown>) => {
          writes.push({ table, type: "insert", payload });
          inserting = true;
          return chain;
        },
        eq: () => chain,
        gt: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: () =>
          Promise.resolve({
            data: table === "conversations" ? conversation : table === "agent_inbox_items" ? inboxItem : null,
            error: null,
          }),
        single: () => Promise.resolve({ data: {}, error: null }),
        then: (r: (v: unknown) => unknown) =>
          Promise.resolve({ error: table === "agent_inbox_items" && inserting ? inboxError : null }).then(r),
      };
      return chain;
    },
    rpc: () => Promise.resolve({ error: null }),
    channel: () => ({ send: () => Promise.resolve(), subscribe: () => ({}) }),
  }),
}));

import { triggerHandoff } from "@/lib/ai/handoff/orchestrator";
import { performHumanHandoff } from "@/lib/agent-engine/agent/human-handoff";

const boundary = {
  organization_id: ORG,
  conversation_id: CONV,
  contact_id: CONTACT,
  service_revision: 1,
  demanda_id: null,
  demanda_revision: null,
};
const input = {
  conversationId: CONV,
  organizationId: ORG,
  reason: "requested_human" as const,
  origem: "mcp_externo" as const,
  serviceBoundary: boundary,
};
const notices = () => writes.filter((w) => w.table === "agent_inbox_items" && w.type === "insert");
const stopped = (over: Record<string, unknown> = {}) => ({
  id: CONV,
  organization_id: ORG,
  contact_id: CONTACT,
  status: "pending",
  bot_silenced_until: "infinity",
  last_handoff_at: new Date(Date.now() - 60_000).toISOString(),
  last_handoff_reason: "requested_human",
  assigned_to_user_id: null,
  metadata: {},
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.assertBoundary.mockReset().mockResolvedValue(undefined);
  m.guardEffect.mockReset().mockResolvedValue(undefined);
  m.decide.mockResolvedValue({ permite: true, motivo: "autorizado" });
  writes = [];
  inboxItem = null;
  inboxError = null;
  conversation = stopped({ status: "ai_handling", bot_silenced_until: null, last_handoff_at: null, last_handoff_reason: null });
});

describe("triggerHandoff: the AI is already stopped", () => {
  // Call 1 is before anything, call 2 right before the silencing write; all later ones come after it.
  it.each([3, 4, 5])("boundary check %i fails: still recorded as handoff, with a Central notice", async (nth) => {
    let calls = 0;
    m.assertBoundary.mockImplementation(async () => {
      if (++calls >= nth) throw new Error("service_boundary_stale");
    });

    const r = await triggerHandoff({ ...input, leadId: "77777777-7777-4777-8777-777777777777" });

    expect(r).toMatchObject({ triggered: true });
    expect(r.incompleta).toBeUndefined();
    expect(notices()).toHaveLength(1);
  });

  it("the notice cannot be written: the result says it is incomplete", async () => {
    inboxError = { message: "boom" };

    const r = await triggerHandoff(input);

    expect(r).toMatchObject({ triggered: true, incompleta: true });
  });

  it.each([
    ["conversa_silenciada", stopped()],
    ["idempotent_5s", stopped({ last_handoff_at: new Date().toISOString() })],
    ["force_human", stopped()],
  ])("repeated call (%s) with no notice creates it", async (name, row) => {
    conversation = row;
    m.decide.mockResolvedValue({ permite: false, motivo: name === "force_human" ? name : "conversa_silenciada" });

    const r = await triggerHandoff(input);

    expect(r).toMatchObject({ triggered: false, retomada: { avisoCriado: true } });
    expect(notices()).toHaveLength(1);
  });

  it("repeated call with an open notice does not duplicate it", async () => {
    conversation = stopped();
    inboxItem = { id: "i", status: "open", created_at: new Date(0).toISOString() };
    m.decide.mockResolvedValue({ permite: false, motivo: "conversa_silenciada" });

    const r = await triggerHandoff(input);

    expect(r.retomada).toEqual({ avisoCriado: false });
    expect(notices()).toHaveLength(0);
  });

  it("a notice the team resolved after this handoff is not reopened", async () => {
    conversation = stopped();
    inboxItem = { id: "i", status: "resolved", created_at: new Date().toISOString() };
    m.decide.mockResolvedValue({ permite: false, motivo: "conversa_silenciada" });

    await triggerHandoff(input);

    expect(notices()).toHaveLength(0);
  });

  it.each([
    ["a person owns it", { assigned_to_user_id: "u" }],
    ["silenced for another reason", { last_handoff_reason: "atendimento_manual" }],
    ["temporary silence", { bot_silenced_until: new Date(Date.now() + 60_000).toISOString() }],
    ["closed", { status: "closed" }],
  ])("CONTROL: %s: nothing is resumed", async (_name, over) => {
    conversation = stopped(over);
    m.decide.mockResolvedValue({ permite: false, motivo: "conversa_silenciada" });

    const r = await triggerHandoff(input);

    expect(r.retomada).toBeUndefined();
    expect(notices()).toHaveLength(0);
  });
});

describe("performHumanHandoff: a later step fails after the AI is stopped", () => {
  const run = async (failingGuard: number, returned: "no" | "before" | "while silencing" = "no") => {
    let calls = 0;
    m.guardEffect.mockImplementation(async () => {
      if (++calls >= failingGuard) throw new Error("service_boundary_stale");
    });
    const sql: string[] = [];
    const db = {
      query: vi.fn(async (q: string) => {
        sql.push(q);
        if (q.includes("as devolvida")) return { rows: [{ devolvida: returned === "before" }] };
        if (q.includes("aviso_episodio") && returned === "while silencing") return { rows: [] };
        return { rows: q.includes("aviso_episodio") ? [{ aviso_episodio: "episode-1" }] : [] };
      }),
    } as unknown as pg.Pool;
    const outcome = await performHumanHandoff(
      db,
      { tenantId: ORG, leadId: CONTACT, conversationId: CONV },
      { reason: "requested_human", conversationSummary: "s", log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never },
    ).then(
      () => null,
      (e: Error) => e.message,
    );
    return { sql, outcome };
  };

  // Guard 1 precedes the first write: nothing is stopped yet, so nothing else is written.
  it.each([2, 3])("guard %i fails: notice and distribution still happen, and the failure surfaces", async (nth) => {
    const { sql, outcome } = await run(nth);

    expect(sql.some((q) => q.includes("insert into agent_inbox_items"))).toBe(true);
    expect(sql.some((q) => q.includes("fn_pedir_roteamento_da_conversa"))).toBe(true);
    expect(outcome).toBe("service_boundary_stale");
  });

  // Without the episode the WhatsApp alert is skipped, and the conversation would stay with the AI on the screen.
  it("the conversation could not be silenced: it is tried again, once, before the notice", async () => {
    const { sql } = await run(2);

    const silence = sql.findIndex((q) => q.includes("bot_silenced_until = $3"));
    expect(silence).toBeGreaterThan(-1);
    expect(silence).toBeLessThan(sql.findIndex((q) => q.includes("insert into agent_inbox_items")));
    expect((await run(3)).sql.filter((q) => q.includes("bot_silenced_until = $3"))).toHaveLength(1);
  });

  // The guard also refuses the turn because a person gave the conversation back: that decision is the newer one.
  it.each([
    ["before", 0],
    ["while silencing", 1],
  ] as const)("given back to the AI %s: no notice and nobody is called", async (when, silences) => {
    const { sql, outcome } = await run(2, when);

    expect(sql.filter((q) => q.includes("bot_silenced_until = $3"))).toHaveLength(silences);
    expect(sql.some((q) => q.includes("insert into agent_inbox_items"))).toBe(false);
    expect(sql.some((q) => q.includes("fn_pedir_roteamento_da_conversa"))).toBe(false);
    expect(outcome).toBe("service_boundary_stale");
  });

  it("CONTROL: the first guard fails: nothing is written", async () => {
    const { sql } = await run(1);
    expect(sql).toEqual([]);
  });
});
