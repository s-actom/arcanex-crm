/** Companies created by an agency get the region that sign-up would give them. */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ locale: "pt-PT", unreadable: false, rpc: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/agencias/modulo", () => ({ seAgenciasDesligado: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/agencias/require-agencia", () => ({
  requireAgencia: async () => ({
    ok: true,
    user: { id: "u1" },
    org: { orgId: "a9830000-0000-4000-8000-000000000001" },
    db: {
      from: () => ({
        select: () => ({
          eq: () => ({
            single: async () =>
              h.unreadable
                ? { data: null, error: { message: "timeout" } }
                : { data: { locale: h.locale }, error: null },
          }),
        }),
      }),
      rpc: h.rpc,
    },
  }),
}));

import { POST } from "@/app/api/v1/agencia/clientes/route";

const post = (extra: Record<string, unknown>, headers: Record<string, string> = {}) =>
  POST(
    new NextRequest("http://localhost/api/v1/agencia/clientes", {
      method: "POST",
      headers: { "Idempotency-Key": "a9830000-0000-4000-8000-000000000002", ...headers },
      body: JSON.stringify({ display_name: "Cliente", slug: "cliente", ...extra }),
    }),
  );

const create = async (extra: Record<string, unknown>, headers: Record<string, string> = {}) => {
  const res = await post(extra, headers);
  expect(res.status).toBe(201);
  expect(h.rpc.mock.calls.at(-1)![0]).toBe("fn_agencia_criar_cliente_regiao");
  return h.rpc.mock.calls.at(-1)![1].p_regiao;
};

beforeEach(() => {
  vi.clearAllMocks();
  h.locale = "pt-PT";
  h.unreadable = false;
  h.rpc.mockResolvedValue({ data: { id: "o1", created: true }, error: null });
});

describe("POST /api/v1/agencia/clientes — region of the client", () => {
  it("uses the agency language and the browser time zone", async () => {
    expect(await create({ browser_timezone: "Europe/Lisbon" }, { "Accept-Language": "en-US" })).toEqual({
      timezone: "Europe/Lisbon",
      currency: "EUR",
      country: "PT",
    });
  });

  it.each([null, 3, ["Europe/Lisbon"], true, "x".repeat(65)])("an invalid hint is ignored: %j", async (bad) => {
    expect(await create({ browser_timezone: bad })).toEqual({});
  });

  it("changes nothing for a pt-BR agency", async () => {
    h.locale = "pt-BR";
    expect(await create({ browser_timezone: "Europe/Lisbon" })).toEqual({});
  });

  it("creates nothing when the agency's language cannot be read", async () => {
    h.unreadable = true;
    expect((await post({ browser_timezone: "Europe/Lisbon" })).status).toBe(503);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("without a browser, the Accept-Language region decides; without it, the column defaults", async () => {
    expect(await create({}, { "Accept-Language": "pt-PT" })).toMatchObject({ currency: "EUR" });
    expect(await create({})).toEqual({});
  });
});
