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
    limited: false,
    limitCalls: [] as unknown[][],
  };
});

const accounts = Array.from({ length: 250 }, (_, i) => ({ id: `u${i + 1}`, email: `person${i + 1}@example.test` }));

function codesTable() {
  const filters: Array<(row: Row) => boolean> = [];
  let patch: Row | null = null;
  let max = Infinity;
  const run = async () => {
    // A turn of the event loop between read and write, as over the network.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const rows = h.codes.filter((row) => filters.every((f) => f(row))).slice(0, max);
    if (patch) rows.forEach((row) => Object.assign(row, patch));
    return rows.map((row) => ({ ...row }));
  };
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: (k: string, v: unknown) => (filters.push((row) => row[k] === v), chain),
    is: (k: string, v: unknown) => (filters.push((row) => (row[k] ?? null) === v), chain),
    limit: (n: number) => ((max = n), chain),
    update: (p: Row) => ((patch = p), chain),
    maybeSingle: async () => ({ data: (await run())[0] ?? null, error: null }),
    then: (resolve: (value: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      run().then((data) => resolve({ data, error: null }), reject),
  };
  return chain;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => codesTable(),
    auth: {
      admin: {
        getUserById: async (id: string) => ({ data: { user: accounts.find((a) => a.id === id) ?? null }, error: null }),
        listUsers: async ({ page, perPage }: { page: number; perPage: number }) => ({
          data: { users: accounts.slice((page - 1) * perPage, page * perPage) },
          error: null,
        }),
        mfa: {
          listFactors: async () => ({ data: h.listError ? null : { factors: [{ id: "f1" }] }, error: h.listError }),
          deleteFactor: async ({ userId }: { userId: string }) => {
            if (!h.deleteError) h.deleted.push(userId);
            return { data: null, error: h.deleteError };
          },
        },
      },
    },
  }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: () => true }));
vi.mock("@/lib/auth/dispositivo-confiavel", () => ({
  esquecerDispositivosConfiaveis: vi.fn(async (id: string) => void h.forgotten.push(id)),
}));
vi.mock("@/lib/auth/rate-limit", async (original) => ({
  ...(await original<typeof import("@/lib/auth/rate-limit")>()),
  authRateLimited: vi.fn(async (...args: unknown[]) => {
    h.limitCalls.push(args);
    return h.limited;
  }),
}));

import { useRecoveryCode as redeem } from "@/app/actions/auth/useRecoveryCode";
import { hashRecoveryCode } from "@/lib/auth/recovery-codes";

const CODE = "ABCD2345";
const seed = (...userIds: string[]) => {
  h.codes = userIds.map((user_id) => ({ id: `code-${user_id}`, user_id, code_hash: hashRecoveryCode(CODE), used_at: null }));
};
const attempt = (n: number) =>
  redeem({ email: `person${n}@example.test`, code: CODE }).catch((e: Error) => e.message);
const REFUSED = { ok: false, error: "invalid_or_used" };
const ACCEPTED = expect.stringContaining("REDIRECT /login?recovery_used=1");

beforeEach(() => {
  Object.assign(h, { listError: null, deleteError: null, limited: false });
  h.deleted.length = 0;
  h.forgotten.length = 0;
  h.limitCalls.length = 0;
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

  it("over the attempt limit nothing is looked up", async () => {
    seed("u5");
    h.limited = true;
    await expect(attempt(5)).resolves.toEqual(REFUSED);
    expect(h.codes[0]!.used_at).toBeNull();
    expect(h.limitCalls[0]).toEqual(["recovery_code", "person5@example.test", { ip: 30, id: 5, windowSec: 300 }]);
  });
});
