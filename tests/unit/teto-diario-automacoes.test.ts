import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { checkDailyLimit } from "@/lib/automation/throttle";

/** Only what `checkDailyLimit` reads: the session, its knobs, the org and the ledger. */
function admin(world: { provider: string; limit: number; sentToday: number }): SupabaseClient {
  return {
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
      for (const m of ["select", "eq", "gte", "order", "limit"]) chain[m] = () => chain;
      chain.maybeSingle = async () => ({ data: row, error: null });
      chain.then = (resolve: (v: unknown) => unknown) =>
        resolve({ data: null, count: table === "pacing_ledger" ? world.sentToday : 0, error: null });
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
