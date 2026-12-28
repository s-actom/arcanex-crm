/**
 * V01, screens: pages outside the `/app` layout ask for the code themselves,
 * before reading anything, and the browser client leads to the challenge.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ debt: true, serviceReads: 0 }));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }),
}));
vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdmin: vi.fn(async () => {
    throw new Error("PLATFORM_GATE");
  }),
}));
vi.mock("@/lib/auth/server", () => {
  const user = { id: "u1", email: "person@example.test", idioma: "pt-BR", is_platform_admin: true, organizations: [] };
  return {
    loadAuthUser: vi.fn(async () => user),
    requireAuth: vi.fn(async () => user),
    orgAtivaSemPortao: vi.fn(async () => ({ orgId: "o1", name: "Org", role: "admin" })),
    mfaEmDivida: vi.fn(async () => h.debt),
    exigirProvaDeMfa: vi.fn(async () => {
      if (h.debt) throw new Error("REDIRECT /login/mfa");
    }),
  };
});
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => {
    h.serviceReads += 1;
    throw new Error("SERVICE_ROLE_READ");
  }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (value: string) => value }));
vi.mock("@/app/actions/auth/verifyMfa", () => ({ verifyMfa: vi.fn() }));
const recover = vi.hoisted(() => vi.fn());
vi.mock("@/app/actions/auth/useRecoveryCode", () => ({ useRecoveryCode: recover }));
vi.mock("@/lib/supabase/browser", () => ({ resetRealtimeAuthentication: vi.fn() }));

beforeEach(() => {
  h.debt = true;
  h.serviceReads = 0;
});

const ADMIN_PAGES = {
  cadastro: () => import("@/app/admin/(protected)/cadastro/page"),
  configuracao: () => import("@/app/admin/(protected)/configuracao/page"),
  "destinos-internos": () => import("@/app/admin/(protected)/destinos-internos/page"),
  email: () => import("@/app/admin/(protected)/email/page"),
  extensoes: () => import("@/app/admin/(protected)/extensoes/page"),
  google: () => import("@/app/admin/(protected)/google/page"),
  marca: () => import("@/app/admin/(protected)/marca/page"),
  meta: () => import("@/app/admin/(protected)/meta/page"),
  microsoft: () => import("@/app/admin/(protected)/microsoft/page"),
  modulos: () => import("@/app/admin/(protected)/modulos/page"),
  sistema: () => import("@/app/admin/(protected)/sistema/page"),
  "tenants/new": () => import("@/app/admin/(protected)/tenants/new/page"),
};

describe("admin pages keep their own gate (a layout does not rerun on navigation)", () => {
  it.each(Object.entries(ADMIN_PAGES))("%s", async (_name, load) => {
    const Page = (await load()).default as (props: unknown) => Promise<unknown>;
    await expect(Page({ searchParams: Promise.resolve({}), params: Promise.resolve({}) })).rejects.toThrow("PLATFORM_GATE");
    expect(h.serviceReads).toBe(0);
  });
});

describe("pages outside /app", () => {
  it("account-suspended challenges before reading billing with the service role", async () => {
    const Page = (await import("@/app/account-suspended/page")).default;
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow("REDIRECT /login/mfa");
    expect(h.serviceReads).toBe(0);
  });

  it("the MCP consent screen challenges and keeps the authorization parameters", async () => {
    const Page = (await import("@/app/oauth/mcp/consentir/page")).default;
    const next = encodeURIComponent("/oauth/mcp/consentir?client_id=abc&state=xyz");
    await expect(Page({ searchParams: Promise.resolve({ client_id: "abc", state: "xyz" }) })).rejects.toThrow(
      `REDIRECT /login/mfa?next=${next}`,
    );
    expect(h.serviceReads).toBe(0);
  });
});

describe("browser", () => {
  const assign = vi.fn();
  const at = (pathname: string, search = "") =>
    Object.defineProperty(window, "location", { configurable: true, value: { pathname, search, assign } });
  const answer403 = () =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { code: "mfa_required", message: "code" } }), { status: 403 })),
    );

  beforeEach(() => assign.mockClear());

  it("the API client leads an mfa_required refusal to the challenge, and still throws", async () => {
    const { apiClient } = await import("@/lib/api/client");
    at("/app/inbox");
    answer403();
    await expect(apiClient.get("/api/v1/conversations")).rejects.toMatchObject({ code: "mfa_required" });
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/login/mfa?next=%2Fapp%2Finbox");
  });

  it("keeps the filters of the address for the way back", async () => {
    const { irAoDesafioDeMfa } = await import("@/lib/auth/ir-ao-desafio-de-mfa");
    at("/app/inbox", "?filtro=minhas");
    irAoDesafioDeMfa();
    expect(assign).toHaveBeenCalledWith("/login/mfa?next=%2Fapp%2Finbox%3Ffiltro%3Dminhas");
  });

  it("does not navigate when already on the challenge", async () => {
    const { apiClient } = await import("@/lib/api/client");
    at("/login/mfa");
    answer403();
    await expect(apiClient.get("/api/v1/conversations")).rejects.toMatchObject({ code: "mfa_required" });
    expect(assign).not.toHaveBeenCalled();
  });

  it("the challenge form drops the realtime token held in memory when the code is accepted", async () => {
    const { MfaForm } = await import("@/components/auth/MfaForm");
    const { verifyMfa } = await import("@/app/actions/auth/verifyMfa");
    const { resetRealtimeAuthentication } = await import("@/lib/supabase/browser");
    // A server redirect is how success reaches the client.
    vi.mocked(verifyMfa).mockRejectedValue(Object.assign(new Error("redirect"), { digest: "NEXT_REDIRECT;replace;/app" }));
    render(<MfaForm />);
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        fireEvent.change(screen.getByLabelText(`Dígito ${i + 1}`), { target: { value: String(i) } });
      });
    }
    expect(verifyMfa).toHaveBeenCalled();
    expect(resetRealtimeAuthentication).toHaveBeenCalled();
  });
});

describe("recovery form over the attempt limit", () => {
  it.each([
    [900, "Muitas tentativas. Tente novamente em 15 minutos."],
    [60, "Muitas tentativas. Tente novamente em 1 minuto."],
    [86_400, "Muitas tentativas. Tente novamente em 24 horas."],
  ])("says how long to wait (%i s)", async (retry_in_seconds, message) => {
    recover.mockResolvedValue({ ok: false, error: "rate_limited", retry_in_seconds });
    const { RecoveryForm } = await import("@/components/auth/RecoveryForm");
    const { unmount } = render(<RecoveryForm />);
    await act(async () => {
      fireEvent.submit(screen.getByRole("button").closest("form")!);
    });
    expect(screen.getByRole("alert").textContent).toBe(message);
    unmount();
  });
});
