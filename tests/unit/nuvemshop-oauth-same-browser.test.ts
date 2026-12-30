/**
 * Connecting a store is finished by the browser that started it. The server action leaves a signed
 * cookie, and the callback checks it before the nonce is used and before the code is exchanged, so a
 * refusal changes nothing: neither the store already connected nor the authorization in progress.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "0d000000-0000-4000-8000-00000000000a";
const USER = "0d000000-0000-4000-8000-0000000000aa";

const h = vi.hoisted(() => ({
  jar: vi.fn(),
  redirect: vi.fn(),
  exchange: vi.fn(),
  rpc: vi.fn(),
  nonces: [] as string[],
  audit: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  env: { INTERNAL_SECRET: "a-test-secret-with-enough-length", NEXT_PUBLIC_APP_URL: "http://localhost:3000" },
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: h.jar }) }));
vi.mock("next/navigation", () => ({ redirect: h.redirect }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({ id: USER, support: null }),
  resolveActiveOrg: async () => ({ orgId: ORG, role: "admin" }),
  mfaEmDivida: async () => false,
}));
vi.mock("@/lib/auth/pode-administrar-empresa", () => ({ podeAdministrarEmpresa: () => true }));
vi.mock("@/lib/impersonate/support", () => ({
  supportWriteError: () => null,
  authenticatedSessionId: async () => "0d000000-0000-4000-8000-0000000000ff",
  supportCallbackWriteAllowed: async () => true,
}));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: async () => ({ nome: "Test" }) }));
vi.mock("@/lib/nuvemshop/config", () => ({
  getConfig: () => ({ appId: "1", clientSecret: "local" }),
  SUBSCRIBED_EVENTS: [],
  eventToSlug: () => "x",
}));
vi.mock("@/lib/nuvemshop/oauth", () => ({
  buildAuthorizeUrl: ({ state }: { state: string }) => `https://store.test/authorize?state=${encodeURIComponent(state)}`,
  exchangeCodeForToken: h.exchange,
}));
vi.mock("@/lib/nuvemshop/api-client", () => ({ NuvemshopApiClient: class {} }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: h.rpc,
    from: () => ({
      insert: async (row: { nonce: string }) => {
        if (h.nonces.includes(row.nonce)) return { error: { code: "23505" } };
        h.nonces.push(row.nonce);
        return { error: null };
      },
      update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
    }),
  }),
}));

const { connectNuvemshop } = await import("@/app/actions/integrations/connectNuvemshop");
const { GET } = await import("@/app/api/v1/integrations/nuvemshop/callback/route");

interface Started {
  state: string;
  cookie: string;
}

/** Starts a connection and returns what the browser keeps: the address and the cookie. */
async function start(): Promise<Started> {
  h.jar.mockClear();
  h.redirect.mockClear();
  await connectNuvemshop();
  const [name, value] = h.jar.mock.calls[0]!;
  const state = new URL(h.redirect.mock.calls[0]![0] as string).searchParams.get("state")!;
  return { state, cookie: `${name}=${value}` };
}

async function comeBack(state: string, cookie?: string): Promise<{ page: string; cookie: string | null }> {
  const res = await GET(
    new NextRequest(
      `http://localhost:3000/api/v1/integrations/nuvemshop/callback?code=c&state=${encodeURIComponent(state)}`,
      cookie ? { headers: { cookie } } : undefined,
    ),
  );
  return { page: await res.text(), cookie: res.headers.get("set-cookie") };
}

function expectRefusedWithoutEffect(page: string): void {
  expect(page).toContain("error=invalid_state");
  expect(h.nonces).toEqual([]);
  expect(h.exchange).not.toHaveBeenCalled();
  expect(h.rpc).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  h.nonces = [];
  h.exchange.mockResolvedValue({ ok: true, accessToken: "t", storeId: "12345", scope: "read_orders" });
  h.rpc.mockImplementation(async (fn: string) => ({
    data: fn === "fn_nuvemshop_connect_store" ? { id: "i", released: 0 } : "\\x00",
    error: null,
  }));
});
afterEach(() => vi.useRealTimers());

describe("connecting a Nuvemshop store", () => {
  it("leaves a cookie that lives as long as the authorization and only on the callback", async () => {
    await start();
    expect(h.jar).toHaveBeenCalledWith(
      "crm_oauth_bind",
      expect.any(String),
      { httpOnly: true, sameSite: "lax", secure: false, path: "/api/v1/integrations/nuvemshop/callback", maxAge: 600 },
    );
  });

  it("finishes in the browser that started it, and clears the cookie", async () => {
    const mine = await start();
    const back = await comeBack(mine.state, mine.cookie);
    expect(back.page).toContain("ok=1");
    expect(h.rpc).toHaveBeenCalledWith("fn_nuvemshop_connect_store", expect.objectContaining({ p_organization_id: ORG }));
    expect(back.cookie).toMatch(/crm_oauth_bind=;.*Path=\/api\/v1\/integrations\/nuvemshop\/callback;.*Max-Age=0/i);
  });

  it("is refused without a cookie, and the browser that started can still finish", async () => {
    const mine = await start();
    const other = await comeBack(mine.state);
    expectRefusedWithoutEffect(other.page);
    expect(other.cookie).toMatch(/crm_oauth_bind=;.*Max-Age=0/i);
    expect((await comeBack(mine.state, mine.cookie)).page).toContain("ok=1");
  });

  it("is refused in another browser, with the cookie of another request", async () => {
    const mine = await start();
    const other = await start();
    expectRefusedWithoutEffect((await comeBack(mine.state, other.cookie)).page);
  });

  it("is refused after the time limit, even with the cookie of the same request", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const mine = await start();
    vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 1);
    expectRefusedWithoutEffect((await comeBack(mine.state, mine.cookie)).page);
  });
});
