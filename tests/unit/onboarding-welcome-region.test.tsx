/** The first step shows the company's zone; the browser only fills a region nobody chose. */
import type { ReactElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  browser: "Europe/Lisbon" as string | undefined,
  accept: vi.fn(),
  toast: vi.fn(),
  company: {} as { data: unknown; error: { message: string } | null },
}));
vi.mock("@/app/actions/onboarding/acceptWelcome", () => ({ acceptWelcome: h.accept }));
vi.mock("sonner", () => ({ toast: { error: h.toast } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (text: string) => text }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ idioma: "pt-PT" }),
  resolveActiveOrg: async () => ({ orgId: "o1", name: "A" }),
}));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: async () => ({ nome: "CRM" }) }));
vi.mock("@/lib/instalacao/retrato", () => ({
  lerRetratoDaInstalacao: async () => ({ empresa: { aindaSemNomeProprio: false } }),
}));
vi.mock("@/app/onboarding/_components/JaEstaPronto", () => ({ JaEstaPronto: () => null }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({ select: () => ({ eq: () => ({ single: async () => h.company }) }) }),
  }),
}));
vi.mock("@/lib/tempo/fuso-do-navegador", () => ({ fusoDoNavegador: () => h.browser }));

import { WelcomeForm } from "@/app/onboarding/welcome/_form";
import WelcomePage from "@/app/onboarding/welcome/page";

const shown = (props: { timezone?: string; regionUndecided?: boolean }, browser?: string) => {
  h.browser = browser;
  const { container } = render(<WelcomeForm orgId="o1" defaultOrgName="A" {...props} />);
  return container.querySelector<HTMLInputElement>('input[name="timezone"]')!.value;
};
// jsdom has no layout: Radix Select scrolls to the chosen option.
Element.prototype.scrollIntoView = vi.fn();
afterEach(() => {
  h.browser = undefined;
  vi.clearAllMocks();
});
const zone = (container: HTMLElement) => container.querySelector<HTMLInputElement>('input[name="timezone"]')!.value;

describe("first onboarding step, time zone", () => {
  it.each(["Africa/Luanda", "Atlantic/Madeira", "Atlantic/Azores", "Europe/Paris", "Europe/London", "Asia/Tokyo"])(
    "a factory company takes the browser zone %s instead of São Paulo",
    (zone) => {
      expect(shown({ timezone: "America/Sao_Paulo", regionUndecided: true }, zone)).toBe(zone);
    },
  );

  it.each(["Africa/Luanda", "Europe/Paris", "Asia/Tokyo"])("keeps the company's zone %s", (zone) => {
    expect(shown({ timezone: zone, regionUndecided: true }, "America/Sao_Paulo")).toBe(zone);
  });

  it("a company that already chose or existed keeps São Paulo", () => {
    expect(shown({ timezone: "America/Sao_Paulo", regionUndecided: false }, "Europe/Lisbon")).toBe(
      "America/Sao_Paulo",
    );
  });

  it("without a browser zone, the company's", () => {
    expect(shown({ timezone: "America/Sao_Paulo", regionUndecided: true })).toBe("America/Sao_Paulo");
  });
});

describe("first onboarding step, page", () => {
  const page = async (company: Record<string, unknown>, browser: string) => {
    h.browser = browser;
    h.company = { data: company, error: null };
    return zone(render((await WelcomePage()) as ReactElement).container);
  };
  const FACTORY = { timezone: "America/Sao_Paulo", region_undecided: true, onboarding_state: {} };

  it("a company nobody configured opens on the browser's zone", async () => {
    expect(await page(FACTORY, "Europe/Lisbon")).toBe("Europe/Lisbon");
  });

  it("whoever comes back sees what they wrote, not the browser's zone", async () => {
    const back = { ...FACTORY, onboarding_state: { welcome: { accepted_at: "2026-12-23T00:00:00Z" } } };
    expect(await page(back, "Europe/Lisbon")).toBe("America/Sao_Paulo");
  });

  it("a chosen region and a zone outside the list stay", async () => {
    expect(await page({ ...FACTORY, region_undecided: false }, "Europe/Lisbon")).toBe("America/Sao_Paulo");
    expect(await page({ ...FACTORY, timezone: "Africa/Maputo" }, "Europe/Lisbon")).toBe("Africa/Maputo");
  });

  it("an unreadable company is an error, never São Paulo", async () => {
    h.company = { data: null, error: { message: "boom" } };
    await expect(WelcomePage()).rejects.toThrow(/organizacao_ilegivel/);
  });
});

describe("first onboarding step, options", () => {
  it.each([
    ["the browser's zone", { timezone: "America/Sao_Paulo", regionUndecided: true }, "Asia/Tokyo"],
    ["the company's zone", { timezone: "Asia/Tokyo", regionUndecided: true }, undefined],
  ])("%s stays on offer after picking another", async (_name, props, browser) => {
    h.browser = browser;
    const { container } = render(<WelcomeForm orgId="o1" defaultOrgName="A" {...props} />);
    const pick = async (name: string) => {
      fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
      fireEvent.keyDown(await screen.findByRole("option", { name }), { key: "Enter" });
    };
    await pick("Lisboa");
    expect(zone(container)).toBe("Europe/Lisbon");
    await pick("Asia/Tokyo");
    expect(zone(container)).toBe("Asia/Tokyo");
  });
});

describe("first onboarding step, refused region", () => {
  it("says why and goes back to the company's zone, so the next submit passes", async () => {
    h.browser = "Europe/Lisbon";
    h.accept.mockResolvedValue({ ok: false, error: "region_in_use", timezone: "Africa/Maputo" });
    const { container } = render(<WelcomeForm orgId="o1" defaultOrgName="Clinica" timezone="America/Sao_Paulo" regionUndecided />);
    expect(zone(container)).toBe("Europe/Lisbon");
    await userEvent.click(screen.getByRole("checkbox"));
    await act(async () => fireEvent.submit(container.querySelector("form")!));
    expect(h.toast).toHaveBeenCalledWith(
      "A empresa já trabalha com preços ou com uma região escolhida, por isso o fuso ficou como estava. Mude-o em Configurações › Empresa.",
    );
    expect(zone(container)).toBe("Africa/Maputo");
  });
});
