/**
 * V01: a second factor has to hold on every path that carries a session.
 *
 * The session client below behaves like the database after migration 9801: an
 * unproven `aal1` session reads nothing and gets a null role. `lib/auth/server`
 * and `lib/auth/require-role` run for real, so what is measured is the gate.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  state: {
    userId: "",
    factor: true,
    aal: "aal1" as "aal1" | "aal2",
    trusted: false,
    platform: false,
    role: "admin" as string,
    membership: true,
    support: null as null | Record<string, unknown>,
    cookies: [] as Array<{ name: string; value: string }>,
    search: {} as Record<string, string>,
  },
  adminReads: [] as Array<{ table: string; filters: Array<[string, unknown]> }>,
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const proven = () => h.state.aal === "aal2" || !h.state.factor || h.state.trusted;

/** A PostgREST-shaped builder that resolves to `rows` for every terminal call. */
function builder(table: string, rows: () => unknown[], filters: Array<[string, unknown]> = []) {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "is", "in", "order", "limit", "or", "not", "neq", "lt", "gt", "lte", "gte", "range", "abortSignal", "filter", "contains", "ilike"]) {
    chain[m] = () => chain;
  }
  chain.eq = (column: string, value: unknown) => {
    filters.push([column, value]);
    return chain;
  };
  chain.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
  chain.single = async () => ({ data: rows()[0] ?? null, error: null });
  chain.then = (resolve: (value: unknown) => unknown) => resolve({ data: rows(), error: null, count: rows().length });
  return chain;
}

function tableRows(table: string): unknown[] {
  if (table === "user_organizations") {
    return h.state.membership
      ? [{ organization_id: ORG, role: h.state.role, organizations: { display_name: "Org", status: "active", locale: "pt-BR" } }]
      : [];
  }
  if (table === "platform_admins") {
    return h.state.platform ? [{ user_id: h.state.userId, scope: "full", mfa_required: true }] : [];
  }
  return [];
}

const sessionUser = () => ({
  id: h.state.userId,
  email: "person@example.test",
  user_metadata: {},
  factors: h.state.factor ? [{ id: "f1", factor_type: "totp", status: "verified" }] : [],
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    from: (table: string) => builder(table, () => (proven() ? tableRows(table) : [])),
    rpc: async (name: string) => {
      if (name === "fn_session_mfa_proven") return { data: proven(), error: null };
      if (name === "fn_user_role_in_org") return { data: proven() ? h.state.role : null, error: null };
      return { data: null, error: null };
    },
    auth: {
      getUser: async () => ({ data: { user: sessionUser() }, error: null }),
      getSession: async () => ({ data: { session: { access_token: "token-under-test", expires_at: 1 } } }),
      getClaims: async () => ({ data: { claims: { sub: h.state.userId, aal: h.state.aal } }, error: null }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: h.state.aal, nextLevel: h.state.factor ? "aal2" : h.state.aal },
          error: null,
        }),
      },
    },
  })),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from: (table: string) => {
      const filters: Array<[string, unknown]> = [];
      h.adminReads.push({ table, filters });
      return builder(table, () => tableRows(table), filters);
    },
    rpc: async () => ({ data: null, error: null }),
  })),
}));
vi.mock("@/lib/impersonate/support", async (original) => ({
  ...(await original<typeof import("@/lib/impersonate/support")>()),
  readSupportContext: vi.fn(async () => h.state.support),
  requireSupportWrite: vi.fn(async () => null),
}));
vi.mock("@/lib/instalacao/modulos", async (original) => ({
  ...(await original<typeof import("@/lib/instalacao/modulos")>()),
  estadoDoModuloComMemoPositivo: vi.fn(async () => "desligado"),
}));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-pathname": "/app/inbox", ...h.state.search }),
  cookies: async () => ({ get: () => undefined, getAll: () => h.state.cookies, set: () => {}, delete: () => {} }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));

import { audit } from "@/lib/audit";
import { orgAtivaDaApi, requireRole } from "@/lib/auth/require-role";
import { loadAuthUser, resolveActiveOrg } from "@/lib/auth/server";

let counter = 0;
beforeEach(() => {
  counter += 1;
  Object.assign(h.state, {
    // A new identity per test: the permission snapshot is cached by user id.
    userId: `11111111-1111-4111-8111-${String(counter).padStart(12, "0")}`,
    factor: true,
    aal: "aal1",
    trusted: false,
    platform: false,
    role: "admin",
    membership: true,
    support: null,
    cookies: [],
  });
  h.adminReads.length = 0;
  vi.mocked(audit).mockClear();
});

const codeOf = async (response: Response) =>
  ((await response.clone().json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code ?? null;

const params = { params: Promise.resolve({ id: "33333333-3333-4333-8333-333333333333" }) };
const request = (path: string) => new NextRequest(`http://app.test${path}`);

const RAW_SESSION_ROUTES: Array<[string, () => Promise<Response>]> = [
  ["contacts/[id]/compras", async () => (await import("@/app/api/v1/contacts/[id]/compras/route")).GET(request("/x"), params)],
  ["contacts/[id]/hierarquia-do-anuncio", async () => (await import("@/app/api/v1/contacts/[id]/hierarquia-do-anuncio/route")).GET(request("/x"), params)],
  ["leads/[id]/contatos-relacionados", async () => (await import("@/app/api/v1/leads/[id]/contatos-relacionados/route")).GET(request("/x"), params)],
  ["leads/[id]/timeline", async () => (await import("@/app/api/v1/leads/[id]/timeline/route")).GET(request("/x"), params)],
  ["leads/[id]/conversas-e-ligacoes", async () => (await import("@/app/api/v1/leads/[id]/conversas-e-ligacoes/route")).GET(request("/x"), params)],
  ["pipelines/[id]/board", async () => (await import("@/app/api/v1/pipelines/[id]/board/route")).GET(request("/x"), params)],
  ["auth/realtime-token", async () => (await import("@/app/api/v1/auth/realtime-token/route")).GET(request("/x"))],
];

describe("orgAtivaDaApi", () => {
  it("refuses a password-only session of someone with a factor, and audits it", async () => {
    const result = await orgAtivaDaApi(await loadAuthUser(), "req-1");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(403);
    expect(await codeOf(result.response)).toBe("mfa_required");
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "authz.denied", metadata: { reason: "mfa_required" } }));
  });

  it("refuses it even without an active organization", async () => {
    h.state.membership = false;
    const result = await orgAtivaDaApi(await loadAuthUser());
    expect(result.ok).toBe(false);
  });

  it.each([
    ["no second factor", { factor: false }],
    ["a trusted device", { trusted: true }],
    ["aal2", { aal: "aal2" as const }],
  ])("lets through: %s", async (_name, change) => {
    Object.assign(h.state, change);
    await expect(orgAtivaDaApi(await loadAuthUser())).resolves.toMatchObject({ ok: true, org: { orgId: ORG } });
  });

  it("lets a support session through (it is aal2 by construction)", async () => {
    Object.assign(h.state, {
      aal: "aal2",
      platform: true,
      support: { status: "active", organization_id: ORG, access_mode: "full", name: "Org" },
    });
    await expect(orgAtivaDaApi(await loadAuthUser())).resolves.toMatchObject({ ok: true, org: { orgId: ORG } });
  });
});

describe("routes that read the session without requireRole", () => {
  it.each(RAW_SESSION_ROUTES)("%s answers 403 mfa_required", async (_name, call) => {
    const response = await call();
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("mfa_required");
  });

  it.each(RAW_SESSION_ROUTES)("%s is unchanged without a second factor", async (_name, call) => {
    h.state.factor = false;
    expect(await codeOf(await call())).not.toBe("mfa_required");
  });

  it.each(RAW_SESSION_ROUTES)("%s is unchanged on a trusted device", async (_name, call) => {
    h.state.trusted = true;
    expect(await codeOf(await call())).not.toBe("mfa_required");
  });

  it("the refused realtime token is not cacheable and carries no token", async () => {
    const response = await RAW_SESSION_ROUTES[6]![1]();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.text()).not.toContain("token-under-test");
  });
});

describe("requireRole once the database is locked", () => {
  it("says mfa_required, not forbidden_role, when the role comes back null", async () => {
    const result = await requireRole("viewer");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(await codeOf(result.response)).toBe("mfa_required");
  });

  it("keeps forbidden_role for a revoked membership without a factor", async () => {
    h.state.factor = false;
    h.state.role = null as unknown as string;
    const result = await requireRole("viewer");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(await codeOf(result.response)).toBe("forbidden_role");
  });

  it.each(["viewer", "admin"] as const)(
    "the platform admin read shortcut also asks for the code (member role %s)",
    async (role) => {
      Object.assign(h.state, { platform: true, role });
      const result = await requireRole("admin", { allowPlatformAdmin: "leitura" });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(await codeOf(result.response)).toBe("mfa_required");
    },
  );

  it("the read shortcut stays open to aal2, to no factor and to a trusted own-organization admin", async () => {
    Object.assign(h.state, { platform: true, aal: "aal2" });
    expect((await requireRole("admin", { allowPlatformAdmin: "leitura" })).ok).toBe(true);
    Object.assign(h.state, { aal: "aal1", factor: false });
    expect((await requireRole("admin", { allowPlatformAdmin: "leitura" })).ok).toBe(true);
    Object.assign(h.state, { factor: true, trusted: true, role: "admin" });
    expect((await requireRole("admin", { allowPlatformAdmin: "leitura" })).ok).toBe(true);
  });

  it("a trusted device never opens another organization's data through platform power", async () => {
    Object.assign(h.state, { platform: true, trusted: true, role: "viewer" });
    const result = await requireRole("admin", { allowPlatformAdmin: "leitura" });
    expect(result.ok).toBe(false);
  });
});

describe("resolveActiveOrg", () => {
  it("sends an unproven session to the challenge, back to the same screen", async () => {
    const user = (await loadAuthUser())!;
    await expect(resolveActiveOrg(user)).rejects.toThrow("REDIRECT /login/mfa?next=%2Fapp%2Finbox");
  });

  it("keeps the filters of the address for the way back", async () => {
    h.state.search = { "x-search": "?filtro=minhas" };
    const user = (await loadAuthUser())!;
    await expect(resolveActiveOrg(user)).rejects.toThrow("REDIRECT /login/mfa?next=%2Fapp%2Finbox%3Ffiltro%3Dminhas");
    h.state.search = {};
  });

  it("asks before the provisional password screen", async () => {
    const user = (await loadAuthUser())!;
    const provisional = { ...user, organizations: user.organizations.map((o) => ({ ...o, senha_provisoria: true })) };
    await expect(resolveActiveOrg(provisional)).rejects.toThrow("REDIRECT /login/mfa");
  });

  it.each([
    ["no second factor", { factor: false }],
    ["a trusted device", { trusted: true }],
  ])("is unchanged with %s", async (_name, change) => {
    Object.assign(h.state, change);
    await expect(resolveActiveOrg((await loadAuthUser())!)).resolves.toMatchObject({ orgId: ORG });
  });
});

describe("the permission snapshot", () => {
  it("does not depend on the locked session: memberships and platform row come by user id", async () => {
    h.state.platform = true;
    const user = (await loadAuthUser())!;
    expect(user.organizations.map((o) => o.organization_id)).toEqual([ORG]);
    expect(user.is_platform_admin).toBe(true);
    for (const table of ["user_organizations", "platform_admins"]) {
      const read = h.adminReads.find((r) => r.table === table);
      expect(read?.filters).toContainEqual(["user_id", h.state.userId]);
    }
  });
});
