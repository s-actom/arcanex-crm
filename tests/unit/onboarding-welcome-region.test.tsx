/** The first step shows the company's zone; the browser only fills a region nobody chose. */
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/actions/onboarding/acceptWelcome", () => ({ acceptWelcome: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (text: string) => text }));
const h = vi.hoisted(() => ({ browser: "Europe/Lisbon" as string | undefined }));
vi.mock("@/lib/tempo/fuso-do-navegador", () => ({ fusoDoNavegador: () => h.browser }));

import { WelcomeForm } from "@/app/onboarding/welcome/_form";

const shown = (props: { timezone?: string; regionUndecided?: boolean }, browser?: string) => {
  h.browser = browser;
  const { container } = render(<WelcomeForm orgId="o1" defaultOrgName="A" {...props} />);
  return container.querySelector<HTMLInputElement>('input[name="timezone"]')!.value;
};
afterEach(() => {
  h.browser = undefined;
});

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
