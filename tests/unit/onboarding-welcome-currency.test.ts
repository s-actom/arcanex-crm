/**
 * First step, region: the action asks the database once (`fn_set_region_from_first_step`, whose
 * rules live in tests/invariants/first-step-region.test.ts) and never writes the region by itself.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const h = vi.hoisted(() => ({
  answer: undefined as { data: string | null; error: { message: string } | null } | undefined,
  rpc: vi.fn(),
  patch: vi.fn(async (..._args: unknown[]) => undefined),
  redirect: vi.fn(),
}));
vi.mock("next/navigation", () => ({ redirect: h.redirect }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/app/actions/onboarding/_shared", () => ({
  OnboardingError: class extends Error {},
  requireOnboardingCtx: async () => ({ orgId: ORG, userId: "u1" }),
  patchOnboardingState: h.patch,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      h.rpc(name, args);
      return h.answer ?? { data: args.p_timezone, error: null };
    },
  }),
}));

import { acceptWelcome } from "@/app/actions/onboarding/acceptWelcome";

const submit = (timezone: string) => {
  const form = new FormData();
  form.set("display_name", "Clinica A");
  form.set("timezone", timezone);
  form.set("organization_id", ORG);
  return acceptWelcome(form);
};

beforeEach(() => {
  vi.clearAllMocks();
  h.answer = undefined;
});

describe("acceptWelcome, region", () => {
  it.each([
    ["Europe/Lisbon", "EUR", "PT"],
    ["Atlantic/Madeira", "EUR", "PT"],
    ["Africa/Luanda", "AOA", undefined],
    ["Europe/London", "USD", undefined],
    ["America/Argentina/Buenos_Aires", "USD", undefined],
    ["America/Sao_Paulo", "BRL", "BR"],
    ["America/Manaus", "BRL", "BR"],
    ["UTC", undefined, undefined],
  ])("%s asks for its three values at once", async (timezone, currency, country) => {
    await submit(timezone);
    expect(h.rpc.mock.calls).toEqual([
      ["fn_set_region_from_first_step", { p_org: ORG, p_timezone: timezone, p_currency: currency, p_country: country }],
    ]);
    expect(h.patch.mock.calls[0]![2]).toEqual({ display_name: "Clinica A" });
    expect(h.redirect).toHaveBeenCalledWith("/onboarding");
  });

  it("a company that keeps its region says so, with its zone, and nothing else is written", async () => {
    h.answer = { data: "America/Sao_Paulo", error: null };
    expect(await submit("Europe/Lisbon")).toEqual({ ok: false, error: "region_in_use", timezone: "America/Sao_Paulo" });
    expect(h.patch).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });

  it("a company that finished the wizard follows the usual path", async () => {
    h.answer = { data: null, error: null };
    await submit("Europe/Lisbon");
    expect(h.patch).toHaveBeenCalled();
  });

  it("a database error is an error, never a step done with the old region", async () => {
    h.answer = { data: null, error: { message: "boom" } };
    expect(await submit("Europe/Lisbon")).toMatchObject({ ok: false, error: "db_error" });
    expect(h.patch).not.toHaveBeenCalled();
  });
});
