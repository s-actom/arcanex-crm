import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { checkDailyLimit } from "@/lib/automation/throttle";

/** Only what `checkDailyLimit` reads: the session, its knobs, the org and the ledger. */
function admin(world: {
  provider: string;
  limit: number | null;
  sentToday: number;
  unreadableCount?: boolean;
  notices?: Record<string, unknown>[];
  /** What `fn_reservar_envio` answers: a ledger row id, or null when the last slot is gone. */
  slot?: string | null;
  asked?: unknown[];
}): SupabaseClient {
  return {
    rpc: async (name: string, args: unknown) => (world.asked?.push([name, args]), { data: world.slot ?? null, error: null }),
    from: (table: string) => {
      const row =
        table === "channel_sessions"
          ? { provider: world.provider, daily_message_limit: world.limit }
          : table === "channel_knobs"
            ? null
            : table === "organizations"
              ? { timezone: "Europe/Lisbon" }
              : null;
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "neq", "gte", "order", "limit"]) chain[m] = () => chain;
      chain.insert = async (line: Record<string, unknown>) => (world.notices?.push(line), { error: null });
      chain.maybeSingle = async () => ({ data: row, error: null });
      chain.then = (resolve: (v: unknown) => unknown) =>
        resolve(
          table === "pacing_ledger" && world.unreadableCount
            ? { data: null, count: null, error: { message: "timeout" } }
            : { data: null, count: table === "pacing_ledger" ? world.sentToday : 0, error: null },
        );
      return chain;
    },
  } as unknown as SupabaseClient;
}

describe("daily cap of a number, automated sends", () => {
  it("counts the pacing ledger and refuses once the cap is used", async () => {
    const verdict = await checkDailyLimit(admin({ provider: "waha", limit: 1, sentToday: 5 }), "o", "s");
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toBe("daily_limit");
    expect(new Date(verdict.retry_at!).getTime()).toBeGreaterThan(Date.now());
  });

  it("lets a number under its cap send", async () => {
    const verdict = await checkDailyLimit(admin({ provider: "waha", limit: 10, sentToday: 5 }), "o", "s");
    expect(verdict.allowed).toBe(true);
  });

  it("does not cap a channel without ban risk, like token sends", async () => {
    const verdict = await checkDailyLimit(admin({ provider: "meta_cloud", limit: 1, sentToday: 5 }), "o", "s");
    expect(verdict.allowed).toBe(true);
  });
});

describe("number without an activation date", () => {
  it("is capped by its own daily limit, not by the first warm-up step", async () => {
    const verdict = await checkDailyLimit(admin({ provider: "waha", limit: 200, sentToday: 50 }), "o", "s");
    expect(verdict.allowed).toBe(true);
  });
});

describe("when the cap holds something back", () => {
  it("tells the team", async () => {
    const notices: Record<string, unknown>[] = [];
    await checkDailyLimit(admin({ provider: "waha", limit: 1, sentToday: 5, notices }), "o", "s");
    expect(notices).toMatchObject([{ organization_id: "o", ref_kind: "channel_session", ref_id: "s" }]);
  });

  it("an unreadable count lets nothing automated through, and retries soon", async () => {
    const verdict = await checkDailyLimit(
      admin({ provider: "waha", limit: 10, sentToday: 0, unreadableCount: true }),
      "o",
      "s",
    );
    expect(verdict.allowed).toBe(false);
    expect(new Date(verdict.retry_at!).getTime()).toBeLessThan(Date.now() + 86_400_000);
  });
});

describe("count and slot in one step", () => {
  it("asks the database for the slot, with the cap, and keeps its id", async () => {
    const asked: unknown[] = [];
    const verdict = await checkDailyLimit(admin({ provider: "waha", limit: 10, sentToday: 5, slot: "r1", asked }), "o", "s", {
      reservar: true,
    });
    expect(verdict).toMatchObject({ allowed: true, reservaId: "r1" });
    expect(asked).toMatchObject([["fn_reservar_envio", { p_teto: 10, p_channel_session_id: "s" }]]);
  });

  it("refuses when another send took the last slot after the read", async () => {
    const verdict = await checkDailyLimit(admin({ provider: "waha", limit: 10, sentToday: 9, slot: null }), "o", "s", {
      reservar: true,
    });
    expect(verdict).toMatchObject({ allowed: false, reason: "daily_limit" });
  });
});
