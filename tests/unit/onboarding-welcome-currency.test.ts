/** First step: currency and country follow the zone only while the company is untouched. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const h = vi.hoisted(() => ({
  org: {} as Record<string, unknown>,
  deals: 0,
  patch: vi.fn(async (..._args: unknown[]) => undefined),
}));
vi.mock("next/navigation", () => ({ redirect: () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/app/actions/onboarding/_shared", () => ({
  OnboardingError: class extends Error {},
  requireOnboardingCtx: async () => ({ orgId: ORG, userId: "u1" }),
  patchOnboardingState: h.patch,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        single: async () => ({ data: h.org, error: null }),
        then: (ok: (r: unknown) => unknown) => ok({ count: table === "crm_leads" ? h.deals : 0, error: null }),
      };
      return query;
    },
  }),
}));

import { acceptWelcome } from "@/app/actions/onboarding/acceptWelcome";

const written = async (timezone: string) => {
  const form = new FormData();
  form.set("display_name", "Clinica A");
  form.set("timezone", timezone);
  form.set("organization_id", ORG);
  await acceptWelcome(form);
  return h.patch.mock.calls.at(-1)![2];
};
const FACTORY = { currency: "BRL", country: null, region_undecided: true };

beforeEach(() => {
  vi.clearAllMocks();
  h.org = { ...FACTORY };
  h.deals = 0;
});

describe("acceptWelcome, currency and country", () => {
  it.each([
    ["Europe/Lisbon", { currency: "EUR", country: "PT" }],
    ["Atlantic/Madeira", { currency: "EUR", country: "PT" }],
    ["Africa/Luanda", { currency: "AOA" }],
    ["Europe/London", { currency: "USD" }],
  ])("a factory company takes the region of %s", async (timezone, region) => {
    expect(await written(timezone)).toEqual({ display_name: "Clinica A", timezone, ...region });
  });

  it.each(["America/Sao_Paulo", "America/Manaus", "UTC"])("changes only the zone for %s", async (timezone) => {
    expect(await written(timezone)).toEqual({ display_name: "Clinica A", timezone });
  });

  it.each([
    ["already chose or existed before", { ...FACTORY, region_undecided: false }, 0],
    ["has another currency", { ...FACTORY, currency: "EUR" }, 0],
    ["has a country", { ...FACTORY, country: "BR" }, 0],
    ["has deals", FACTORY, 1],
  ])("never touches a company that %s", async (_name, org, deals) => {
    h.org = org;
    h.deals = deals;
    expect(await written("Europe/Lisbon")).toEqual({ display_name: "Clinica A", timezone: "Europe/Lisbon" });
  });
});
