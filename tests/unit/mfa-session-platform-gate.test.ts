// @vitest-environment node
/**
 * V01, platform side: once `platform_admins` and `fn_is_platform_admin` are
 * closed to an unproven session, the three platform gates must lead to the code
 * challenge, never to "forbidden".
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  factor: true,
  aal: "aal1" as "aal1" | "aal2",
  platform: true,
  path: "/admin/marca",
  search: "",
  redirected: "",
}));

const proven = () => h.aal === "aal2" || !h.factor;
const user = () => ({
  id: "11111111-1111-4111-8111-111111111111",
  factors: h.factor ? [{ id: "f1", factor_type: "totp", status: "verified" }] : [],
});
const client = () => {
  const row = () => (h.platform && proven() ? { user_id: user().id, scope: "full", mfa_required: false } : null);
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is"]) chain[m] = () => chain;
  chain.maybeSingle = async () => ({ data: row(), error: null });
  return {
    from: () => chain,
    rpc: async () => ({ data: !!row(), error: null }),
    auth: {
      getUser: async () => ({ data: { user: user() }, error: null }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: h.aal, nextLevel: h.factor ? "aal2" : h.aal },
          error: null,
        }),
      },
    },
  };
};

vi.mock("@supabase/ssr", () => ({ createServerClient: () => client() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => client()) }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-pathname": h.path, "x-search": h.search }),
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    h.redirected = url;
    throw new Error(`REDIRECT ${url}`);
  },
}));

import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import type { AuthUser } from "@/lib/auth/types";
import { regraPlatformAdmin } from "@/lib/extensions/http";
import { proxy } from "@/proxy";

beforeEach(() => {
  Object.assign(h, { factor: true, aal: "aal1", platform: true, path: "/admin/marca", search: "", redirected: "" });
});

const admin = { id: "11111111-1111-4111-8111-111111111111", is_platform_admin: true } as AuthUser;
const throughProxy = () => proxy(new NextRequest("http://app.test/admin/marca"));

describe("requirePlatformAdmin", () => {
  it("sends the challenge back to the address with its filters", async () => {
    h.search = "?aba=cores";
    await expect(requirePlatformAdmin()).rejects.toMatchObject({ code: "mfa_required" });
    expect(h.redirected).toBe("/login/mfa?next=%2Fadmin%2Fmarca%3Faba%3Dcores");
  });
  it("challenges instead of answering forbidden", async () => {
    await expect(requirePlatformAdmin()).rejects.toMatchObject({ code: "mfa_required" });
  });
  it("still forbids someone without the platform row and without a factor", async () => {
    Object.assign(h, { factor: false, platform: false });
    await expect(requirePlatformAdmin()).rejects.toThrow("REDIRECT /admin/forbidden");
  });
  it.each([{ aal: "aal2" as const }, { factor: false }])("is unchanged for %o", async (change) => {
    Object.assign(h, change);
    await expect(requirePlatformAdmin()).resolves.toMatchObject({ platformAdmin: { scope: "full" } });
  });
});

describe("regraPlatformAdmin", () => {
  it("answers mfa_required instead of forbidden", async () => {
    await expect(regraPlatformAdmin(admin)).resolves.toEqual({ ok: false, codigo: "mfa_required" });
  });
  it("is unchanged at aal2", async () => {
    h.aal = "aal2";
    await expect(regraPlatformAdmin(admin)).resolves.toMatchObject({ ok: true });
  });
});

describe("proxy on /admin", () => {
  it("sends an unproven session to the challenge, back to the same screen", async () => {
    const location = new URL((await throughProxy()).headers.get("location")!);
    expect(location.pathname).toBe("/login/mfa");
    expect(location.searchParams.get("next")).toBe("/admin/marca");
  });
  it("keeps the filters of the address for the way back", async () => {
    const res = await proxy(new NextRequest("http://app.test/admin/marca?aba=cores"));
    expect(new URL(res.headers.get("location")!).searchParams.get("next")).toBe("/admin/marca?aba=cores");
  });
  it("still forbids someone without platform power and without a factor", async () => {
    Object.assign(h, { factor: false, platform: false });
    expect(new URL((await throughProxy()).headers.get("location")!).pathname).toBe("/admin/forbidden");
  });
  it("still forbids a proven session without platform power", async () => {
    Object.assign(h, { aal: "aal2", platform: false });
    expect(new URL((await throughProxy()).headers.get("location")!).pathname).toBe("/admin/forbidden");
  });
  it("lets a proven platform admin through", async () => {
    h.aal = "aal2";
    expect((await throughProxy()).headers.get("location")).toBeNull();
  });
});
