/**
 * A routing request that keeps failing (here: who can take it cannot be read) goes
 * on retrying, but after a few failures the Central is told, once.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createAdminClient } from "@/lib/supabase/admin";
import { runRoutingWorker } from "@/lib/routing/worker";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => false) }));
vi.mock("@/lib/routing/eligibles", async (original) => ({
  ...(await original<object>()),
  loadEligibleAttendants: vi.fn(async () => {
    throw new Error("read of attendants failed");
  }),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const CONV = "11111111-1111-4111-8111-111111111111";
let metadata: Record<string, unknown> = {};
let noticeError: { message: string } | null = null;
let notices: Array<Record<string, unknown>> = [];

function admin() {
  return {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "fn_routing_unassigned_notice") notices.push(args);
      return { data: null, error: fn === "fn_routing_unassigned_notice" ? noticeError : null };
    },
    from: (table: string) => {
      let op = "select";
      let data: Record<string, unknown> = {};
      const filters: unknown[] = [];
      const answer = () => {
        if (table === "event_log" && op === "update") {
          if (data.status === "processing") {
            const now = new Date().toISOString();
            return { id: "e1", updated_at: now, next_attempt_at: now, payload: { organization_id: ORG, conversation_id: CONV }, metadata };
          }
          metadata = data.metadata as Record<string, unknown>;
          return [{ id: "e1" }];
        }
        if (table === "event_log") {
          return filters.includes("processing") ? [] : [{ id: "e1", organization_id: ORG, consumed_by: [], attempts: 0 }];
        }
        if (table === "conversations") {
          return { id: CONV, organization_id: ORG, contact_id: "c", channel_session_id: null, assigned_to_user_id: null, status: "pending", metadata: {}, last_inbound_at: null, sector_id: null };
        }
        if (table === "organizations") return { settings: { routing: { mode: "round_robin" } } };
        return null;
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chain: any = {
        select: () => chain,
        update: (d: Record<string, unknown>) => ((op = "update"), (data = d), chain),
        eq: (_c: string, v: unknown) => (filters.push(v), chain),
        lte: () => chain,
        or: () => chain,
        in: () => chain,
        is: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: () => chain,
        single: () => chain,
        then: (r: (v: unknown) => unknown) => Promise.resolve({ data: answer(), error: null }).then(r),
      };
      return chain;
    },
  };
}

const rounds = async (n: number) => {
  for (let i = 0; i < n; i++) await runRoutingWorker();
};

beforeEach(() => {
  metadata = {};
  notices = [];
  noticeError = null;
  vi.mocked(createAdminClient).mockImplementation(() => admin() as never);
});

describe("routing worker · persistent failure", () => {
  it("warns the Central after five failures, and only once", async () => {
    await rounds(4);
    expect(notices).toHaveLength(0);
    await rounds(1);
    expect(notices).toEqual([{ p_org: ORG, p_conversation: CONV, p_reason: "routing_failed" }]);
    await rounds(5);
    expect(notices).toHaveLength(1);
  });

  it("a notice that was not written is tried again on the next round", async () => {
    noticeError = { message: "down" };
    await rounds(5);
    noticeError = null;
    await rounds(2);
    expect(notices).toHaveLength(2);
  });
});
