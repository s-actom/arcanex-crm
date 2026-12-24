/**
 * V07: a valid recovery code works for any account of the installation, is
 * spent once, is not spent when the factor stays, and attempts are limited.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => {
  process.env.INTERNAL_SECRET = "test-only-recovery-secret-0123456789abcdef";
  return {
    codes: [] as Array<Record<string, unknown>>,
    listError: null as null | { message: string },
    deleteError: null as null | { message: string },
    deleted: [] as string[],
    forgotten: [] as string[],
    ip: "203.0.113.1",
    signedIn: null as null | { id: string; email: string },
    rowError: null as null | { message: string },
    userError: null as null | { message: string },
    burnError: null as null | { message: string },
    endError: null as null | { message: string },
    ended: [] as string[],
    events: [] as string[],
  };
});

const accounts = Array.from({ length: 250 }, (_, i) => ({ id: `u${i + 1}`, email: `person${i + 1}@example.test` }));

function codesTable() {
  const filters: Array<(row: Row) => boolean> = [];
  let patch: Row | null = null;
  let max = Infinity;
  const failure = () => (patch ? h.burnError : h.rowError);
  const run = async () => {
    // A turn of the event loop between read and write, as over the network.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const rows = h.codes.filter((row) => filters.every((f) => f(row))).slice(0, max);
    if (failure()) return null;
    if (patch) rows.forEach((row) => Object.assign(row, patch));
    return rows.map((row) => ({ ...row }));
  };
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: (k: string, v: unknown) => (filters.push((row) => row[k] === v), chain),
    is: (k: string, v: unknown) => (filters.push((row) => (row[k] ?? null) === v), chain),
    limit: (n: number) => ((max = n), chain),
    update: (p: Row) => ((patch = p), chain),
    maybeSingle: async () => ({ data: (await run())?.[0] ?? null, error: failure() }),
    then: (resolve: (value: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      run().then((data) => resolve({ data, error: failure() }), reject),
  };
  return chain;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => codesTable(),
    rpc: async (name: string, args: { p_user: string }) => {
      if (name !== "fn_end_user_sessions") throw new Error(`unexpected rpc ${name}`);
      if (!h.endError) {
        h.ended.push(args.p_user);
        h.events.push("sessions");
      }
      return { data: 1, error: h.endError };
    },
    auth: {
      admin: {
        getUserById: async (id: string) => ({
          data: { user: h.userError ? null : (accounts.find((a) => a.id === id) ?? null) },
          error: h.userError,
        }),
        listUsers: async ({ page, perPage }: { page: number; perPage: number }) => ({
          data: { users: accounts.slice((page - 1) * perPage, page * perPage) },
          error: null,
        }),
        mfa: {
          listFactors: async () => ({ data: h.listError ? null : { factors: [{ id: "f1" }] }, error: h.listError }),
          deleteFactor: async ({ userId }: { userId: string }) => {
            if (!h.deleteError) {
              h.deleted.push(userId);
              h.events.push("factor");
            }
            return { data: null, error: h.deleteError };
          },
        },
      },
    },
  }),
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(h.ip ? { "x-forwarded-for": h.ip } : {}),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (email: string) => `hash(${email.length})`,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: h.signedIn }, error: null }) } }),
}));
vi.mock("@/lib/auth/dispositivo-confiavel", () => ({
  esquecerDispositivosConfiaveis: vi.fn(async (id: string) => void h.forgotten.push(id)),
}));
vi.mock("@/lib/notifications/encerrar-push-de-todos-os-aparelhos", () => ({
  encerrarPushDeTodosOsAparelhos: vi.fn(async (id: string) => void h.events.push(`push:${id}`)),
}));

import { useRecoveryCode as redeem } from "@/app/actions/auth/useRecoveryCode";
import { audit } from "@/lib/audit";
import { recoveryCodeWait } from "@/lib/auth/rate-limit";
import { hashRecoveryCode } from "@/lib/auth/recovery-codes";

const CODE = "ABCD2345";
const seed = (...userIds: string[]) => {
  h.codes = userIds.map((user_id) => ({ id: `code-${user_id}`, user_id, code_hash: hashRecoveryCode(CODE), used_at: null }));
};
const attempt = (n: number) =>
  redeem({ email: `person${n}@example.test`, code: CODE }).catch((e: Error) => e.message);
const REFUSED = { ok: false, error: "invalid_or_used" };
const UNAVAILABLE = { ok: false, error: "service_unavailable" };
// The counters are real and live in memory for the whole file: every case uses its own day.
let day = Date.UTC(2030, 0, 1);
const ACCEPTED = expect.stringContaining("REDIRECT /login?recovery_used=1");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime((day += 86_400_000));
  Object.assign(h, {
    ip: "203.0.113.1",
    listError: null,
    deleteError: null,
    rowError: null,
    userError: null,
    burnError: null,
    endError: null,
    signedIn: null,
  });
  vi.mocked(audit).mockClear();
  h.ended.length = 0;
  h.events.length = 0;
  h.deleted.length = 0;
  h.forgotten.length = 0;
});

describe("recovery code", () => {
  it.each([5, 201])("account %i gets in", async (n) => {
    seed(`u${n}`);
    await expect(attempt(n)).resolves.toEqual(ACCEPTED);
    expect(h.deleted).toEqual([`u${n}`]);
    expect(h.forgotten).toEqual([`u${n}`]);
    expect(h.codes[0]!.used_at).not.toBeNull();
  });

  it("someone else's code is refused and stays unspent", async () => {
    seed("u7");
    await expect(attempt(8)).resolves.toEqual(REFUSED);
    expect(h.codes[0]!.used_at).toBeNull();
    expect(h.deleted).toEqual([]);
  });

  it("two requests at once: only one gets in", async () => {
    seed("u5");
    const results = await Promise.all([attempt(5), attempt(5)]);
    expect(results.filter((r) => typeof r === "string")).toHaveLength(1);
    expect(results).toContainEqual(REFUSED);
  });

  it.each(["listError", "deleteError"] as const)("%s: the code is not spent", async (failure) => {
    seed("u5");
    h[failure] = { message: "upstream" };
    await expect(attempt(5)).resolves.toEqual({ ok: false, error: "service_unavailable" });
    expect(h.codes[0]!.used_at).toBeNull();
  });

  it("ends the other sessions and their push before the factor goes", async () => {
    seed("u5");
    await expect(attempt(5)).resolves.toEqual(ACCEPTED);
    expect(h.ended).toEqual(["u5"]);
    expect(h.events).toEqual(["sessions", "push:u5", "factor"]);
  });

  it("sessions that cannot be ended leave the factor in place and the code unspent", async () => {
    seed("u5");
    h.endError = { message: "upstream" };
    await expect(attempt(5)).resolves.toEqual(UNAVAILABLE);
    expect(h.deleted).toEqual([]);
    expect(h.codes[0]!.used_at).toBeNull();
  });

  it.each(["rowError", "userError", "burnError"] as const)("%s is a temporary failure, not a wrong code", async (failure) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    seed("u5");
    h[failure] = { message: "upstream" };
    await expect(attempt(5)).resolves.toEqual(UNAVAILABLE);
    expect(log).toHaveBeenCalled();
    expect(h.deleted).toEqual([]);
    log.mockRestore();
  });
});

/** A well-formed code that no account holds. */
const miss = (n: number) =>
  redeem({ email: `person${n}@example.test`, code: "ZZZZ9999" }).catch((e: Error) => e.message);

describe("recovery code attempt limits", () => {
  const limited = expect.objectContaining({ ok: false, error: "rate_limited" });
  it("says how long to wait, without spending the code", async () => {
    seed("u9");
    for (let i = 0; i < 5; i++) await expect(miss(9)).resolves.toEqual(REFUSED);
    await expect(attempt(9)).resolves.toEqual({ ok: false, error: "rate_limited", retry_in_seconds: 900 });
    expect(h.codes[0]!.used_at).toBeNull();
  });

  it("one address cannot keep the owner out from another", async () => {
    seed("u10");
    h.ip = "198.51.100.7";
    for (let i = 0; i < 40; i++) await miss(10);
    await expect(miss(10)).resolves.toEqual(limited);
    h.ip = "203.0.113.50";
    await expect(attempt(10)).resolves.toEqual(ACCEPTED);
  });

  it("answers the same for an account that does not exist", async () => {
    for (let i = 0; i < 5; i++) await miss(9999);
    await expect(miss(9999)).resolves.toEqual(limited);
  });

  it("caps one account over many addresses at 20 000 a day", async () => {
    seed("u11");
    for (let i = 0; i < 20_000; i++) {
      h.ip = `10.${(i >> 8) & 255}.${i & 255}.1`;
      // The limiter itself: 20 000 refused codes would wait 200 ms each.
      await expect(recoveryCodeWait("person11@example.test", null)).resolves.toBeNull();
    }
    h.ip = "203.0.113.99";
    await expect(attempt(11)).resolves.toEqual(limited);
  });

  it("without a client address only the per-account cap applies", async () => {
    seed("u12");
    h.ip = "";
    for (let i = 0; i < 50; i++) await miss(12);
    await expect(attempt(12)).resolves.toEqual(ACCEPTED);
  });
});

describe("recovery code: strangers cannot keep the owner out", () => {
  const limited = expect.objectContaining({ ok: false, error: "rate_limited" });
  const owner = (n: number) => ({ id: `u${n}`, email: `person${n}@example.test` });
  /** `count` anonymous guesses from the addresses `address(i)`, through the limiter alone. */
  async function flood(n: number, count: number, address: (i: number) => string) {
    let accepted = 0;
    for (let i = 0; i < count; i++) {
      h.ip = address(i);
      if ((await recoveryCodeWait(`person${n}@example.test`, null)) === null) accepted++;
    }
    return accepted;
  }

  it("one IPv6 /64 is one address: it gets 5 tries in 15 minutes and closes nothing", async () => {
    seed("u20");
    expect(await flood(20, 1200, (i) => `2001:db8:1:2:${(i >> 8).toString(16)}:${(i & 255).toString(16)}::1`)).toBe(5);
    h.ip = "203.0.113.50";
    await expect(attempt(20)).resolves.toEqual(ACCEPTED);
  });

  it.each([
    ["three IPv4 addresses", (i: number) => `198.51.100.${i % 3}`],
    ["no proxy, so no address at all", () => ""],
    ["a new address every time", (i: number) => `10.${(i >> 8) & 255}.${i & 255}.1`],
  ])("after %s, the owner who proved the password still gets in", async (_name, address) => {
    seed("u21");
    // A whole day of guesses, one every 4 seconds: enough to use the public ceiling up.
    const start = Math.ceil(Date.now() / 86_400_000) * 86_400_000;
    let accepted = 0;
    for (let i = 0; i < 21_600; i++) {
      vi.setSystemTime(start + i * 4_000);
      accepted += await flood(21, 1, () => address(i));
    }
    expect(accepted).toBeLessThanOrEqual(20_000);
    h.ip = address(0);
    h.signedIn = owner(21);
    await expect(attempt(21)).resolves.toEqual(ACCEPTED);
  });

  it("the session of another account does not open the separate budget", async () => {
    seed("u22");
    for (let i = 0; i < 5; i++) await miss(22);
    h.signedIn = owner(23);
    await expect(attempt(22)).resolves.toEqual(limited);
  });

  it("who proved the password is capped too", async () => {
    h.signedIn = owner(24);
    for (let i = 0; i < 5; i++) await expect(miss(24)).resolves.toEqual(REFUSED);
    await expect(miss(24)).resolves.toEqual(limited);
  });

  it("who proved the password has a daily ceiling across connections", async () => {
    h.signedIn = owner(25);
    const start = Math.ceil(Date.now() / 86_400_000) * 86_400_000;
    let accepted = 0;
    for (let i = 0; i < 1100; i++) {
      vi.setSystemTime(start + i * 1_000);
      h.ip = `10.9.${(i >> 8) & 255}.${i & 255}`;
      if ((await recoveryCodeWait(owner(25).email, "u25")) === null) accepted++;
    }
    expect(accepted).toBe(1000);
    await expect(recoveryCodeWait(owner(25).email, "u25")).resolves.toMatchObject({ scope: "own" });
  });

  it("one address is capped across accounts", async () => {
    for (let n = 100; n < 130; n++) await expect(miss(n)).resolves.toEqual(REFUSED);
    await expect(miss(130)).resolves.toEqual(limited);
  });

  it("an office behind one address does not share the five tries", async () => {
    for (let i = 0; i < 6; i++) await miss(31);
    seed("u32");
    await expect(attempt(32)).resolves.toEqual(ACCEPTED);
  });

  it("the block is recorded with the hash of the account, never the e-mail", async () => {
    for (let i = 0; i < 6; i++) await miss(33);
    const record = vi
      .mocked(audit)
      .mock.calls.map(([event]) => event)
      .find((e) => e.action === "auth.recovery_code_rate_limited");
    expect(record?.metadata).toMatchObject({ scope: "pair", email_hash: "hash(21)" });
    expect(JSON.stringify(record)).not.toContain("person33@example.test");
  });
});
