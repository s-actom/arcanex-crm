/**
 * The admin panel creates the organization in one SQL call, and the default pipeline is seeded
 * on that insert: the language must travel in `p_request`, resolved on the server with the same
 * rule as sign-up (screen language, then Accept-Language). The idempotency hash covers only what
 * the client sent, so a replay from another browser is still the same request.
 */
import { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bancoFalso, type BancoFalso } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({
  ator: "a2180000-0000-4000-8000-000000000001",
  escrita: vi.fn(),
  audit: vi.fn(),
  invite: vi.fn(),
  ligada: false,
  banco: undefined as unknown as BancoFalso,
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDivida: async () => false, loadAuthUser: async () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/requirePlatformAdmin")>()),
  requirePlatformAdminEscrita: h.escrita,
}));
vi.mock("@/lib/instalacao/modulos", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/instalacao/modulos")>()),
  moduloLigado: async (_db: unknown, modulo: string) => modulo === "cobranca" && h.ligada,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco.cliente }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/auth/issue-invite", () => ({ issueInvite: h.invite }));

import { POST } from "@/app/api/v1/admin/tenants/route";
import { perfilDaEmpresaNova } from "@/lib/auth/perfil-da-empresa-nova";

const ORG = "a2180000-0000-4000-8000-000000000002";
const PLANO = "a2180000-0000-4000-8000-000000000009";
const pedido = (extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  new NextRequest("http://localhost/api/v1/admin/tenants", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "a2180000-0000-4000-8000-000000000003", ...headers },
    body: JSON.stringify({ display_name: "Minha organização", slug: "minha-org", owner_email: "owner@example.test", ...extra }),
  });
let planoLido: Record<string, unknown> | null;
const pRequest = () =>
  h.banco.rpcs.find((r) => r.nome === "fn_create_tenant_with_owner")?.args.p_request as Record<string, unknown> | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  h.ligada = false;
  planoLido = { id: PLANO, intervalo: "mes", trial_dias: 14, max_assentos: null, max_canais: null, arquivado_em: null };
  h.escrita.mockResolvedValue({ user: { id: h.ator, email: "owner@example.test", user_metadata: {} }, platformAdmin: { scope: "full" } });
  h.banco = bancoFalso(
    (c) => (c.tabela === "cobranca_planos" ? { data: planoLido } : {}),
    () => ({ data: { id: ORG, display_name: "Minha organização", slug: "minha-org", created: true, invite_id: h.ator, issued_at: 1 } }),
  );
});

const rpc = () => h.banco.rpcs.find((r) => r.nome === "fn_create_tenant_with_owner")!.args;
const admin = (locale?: string) =>
  h.escrita.mockResolvedValue({
    user: { id: h.ator, email: "owner@example.test", user_metadata: locale ? { locale } : {} },
    platformAdmin: { scope: "full" },
  });

beforeEach(() => vi.stubEnv("APP_LOCALE", ""));
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/v1/admin/tenants — language of the new organization", () => {
  it("follows the language of the admin screen", async () => {
    admin("pt-PT");
    await POST(pedido({}, { "Accept-Language": "fr" }));
    expect(pRequest()?.locale).toBe("pt-PT");
  });

  it("falls back to the installation, then to Accept-Language", async () => {
    vi.stubEnv("APP_LOCALE", "es");
    await POST(pedido({}, { "Accept-Language": "fr" }));
    expect(pRequest()?.locale).toBe("es");
    vi.clearAllMocks();
    h.banco.rpcs.length = 0;
    vi.stubEnv("APP_LOCALE", "");
    admin();
    await POST(pedido({}, { "Accept-Language": "fr-FR,fr;q=0.9" }));
    expect(pRequest()?.locale).toBe("fr");
  });

  it("accepts an explicit served language and refuses any other", async () => {
    admin("pt-BR");
    await POST(pedido({ locale: "pt-PT" }));
    expect(pRequest()?.locale).toBe("pt-PT");
    h.banco.rpcs.length = 0;
    expect((await POST(pedido({ locale: "xx" }))).status).toBe(400);
    expect(h.banco.rpcs).toEqual([]);
  });

  it("the hash does not change with the language the server resolved", async () => {
    admin("pt-PT");
    await POST(pedido());
    const first = rpc();
    h.banco.rpcs.length = 0;
    admin("es");
    await POST(pedido());
    expect(rpc().p_hash).toBe(first.p_hash);
    const { locale: _resolved, ...sent } = first.p_request as Record<string, unknown>;
    expect(first.p_hash).toBe(createHash("sha256").update(JSON.stringify(sent)).digest("hex"));
  });

  it("fills time zone, currency and country with the sign-up rule", async () => {
    admin("pt-PT");
    await POST(pedido({}, { "Accept-Language": "pt-PT,pt;q=0.9" }));
    expect(pRequest()).toMatchObject({ timezone: "Europe/Lisbon", currency: "EUR" });
    expect(pRequest()).toEqual(
      expect.objectContaining(perfilDaEmpresaNova({ idioma: "pt-PT", acceptLanguage: "pt-PT,pt;q=0.9" })),
    );
  });

  it("what the administration sends wins over what the server infers", async () => {
    admin("pt-PT");
    const sent = { timezone: "America/Sao_Paulo", currency: "BRL", country: "BR" };
    await POST(pedido(sent, { "Accept-Language": "pt-PT" }));
    expect(pRequest()).toMatchObject(sent);
  });

  it.each([{ timezone: "America/Sao_Paulo" }, { currency: "BRL" }, { country: "BR" }])(
    "a region the administrator sends is a choice: %j",
    async (sent) => {
      admin("pt-PT");
      await POST(pedido(sent));
      expect(pRequest()).toHaveProperty("region_chosen", true);
    },
  );

  it("a guessed region is not a choice, and the client cannot say otherwise", async () => {
    admin("pt-PT");
    await POST(pedido({ browser_timezone: "Europe/Lisbon", region_chosen: true }));
    expect(pRequest()).not.toHaveProperty("region_chosen");
  });

  const hash = () => rpc().p_hash;

  it("the browser time zone is a hint with the sign-up rule, never a stored field", async () => {
    admin("pt-PT");
    await POST(pedido({}, { "Accept-Language": "en-US" }));
    const without = hash();
    h.banco.rpcs.length = 0;
    await POST(pedido({ browser_timezone: "Europe/Lisbon" }, { "Accept-Language": "en-US" }));
    expect(pRequest()).toMatchObject({ timezone: "Europe/Lisbon", currency: "EUR", country: "PT" });
    expect(pRequest()).not.toHaveProperty("browser_timezone");
    expect(hash()).toBe(without);
  });

  it("a pt-BR screen keeps the column defaults whatever the browser says", async () => {
    admin("pt-BR");
    const res = await POST(pedido({ browser_timezone: "Europe/Lisbon" }));
    expect(res.status).toBe(201);
    for (const key of ["timezone", "currency", "country"]) expect(pRequest()).not.toHaveProperty(key);
  });

  it("a browser time zone outside the offered list is stored, never replaced", async () => {
    admin("pt-PT");
    const res = await POST(pedido({ browser_timezone: "Europe/Berlin" }, { "Accept-Language": "pt" }));
    expect(res.status).toBe(201);
    expect(pRequest()).toMatchObject({ timezone: "Europe/Berlin", currency: "EUR" });
  });

  it("a time zone chosen by hand wins over the browser and drives currency and country", async () => {
    admin("pt-PT");
    await POST(pedido({ timezone: "Europe/Madrid", browser_timezone: "Europe/Lisbon" }, { "Accept-Language": "en-US" }));
    expect(pRequest()).toMatchObject({ timezone: "Europe/Madrid", currency: "EUR" });
    h.banco.rpcs.length = 0;
    await POST(pedido({ timezone: "Europe/Lisbon" }, { "Accept-Language": "en-US" }));
    expect(pRequest()).toMatchObject({ timezone: "Europe/Lisbon", currency: "EUR", country: "PT" });
  });

  it("the hint never goes ahead of the zone chosen by hand", async () => {
    admin("pt-PT");
    await POST(pedido({ timezone: "America/Mexico_City", browser_timezone: "Europe/Lisbon" }));
    expect(pRequest()).toMatchObject({ timezone: "America/Mexico_City", currency: "MXN" });
  });

  it.each([null, 3, ["Europe/Lisbon"], { z: 1 }, true, "x".repeat(65)])(
    "an invalid hint is ignored, never refused: %j",
    async (browser_timezone) => {
      admin("pt-PT");
      const res = await POST(pedido({ browser_timezone }));
      expect(res.status).toBe(201);
    },
  );

  it("refuses a time zone, currency or country the settings screen cannot show", async () => {
    admin("pt-PT");
    for (const bad of [{ timezone: "Mars/Base" }, { currency: "XXX" }, { country: "ZZ" }]) {
      expect((await POST(pedido(bad))).status).toBe(400);
    }
    expect(h.banco.rpcs).toEqual([]);
  });
});
