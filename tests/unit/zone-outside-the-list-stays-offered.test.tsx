/** A saved time zone outside the offered list must still be on offer after picking another one. */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/app/actions/settings/updateTenant", () => ({ updateTenant: vi.fn() }));
vi.mock("@/app/actions/settings/updateProfile", () => ({ updateProfile: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { ProfileForm } from "@/app/app/settings/profile/_form";
import { TenantForm } from "@/app/app/settings/tenant/_form";
import { ScheduleDialog } from "@/app/app/team/_components/AttendantsClient";
import { HorarioDoSetorDialog } from "@/app/app/team/_components/HorarioDoSetor";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import type { TenantInput } from "@/lib/schemas/settings";

const ZONE = "Asia/Tokyo";
const SCHEDULE = { timezone: ZONE, windows: [] };

beforeAll(() => {
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

const tenant = {
  display_name: "A",
  legal_name: "A",
  cnpj: null,
  timezone: ZONE,
  locale: "pt-BR",
  currency: "USD",
  media_retention_days: 365,
  media_retention_enforced: true,
  dpo_email: null,
  privacy_policy_url: null,
  country: null,
} as TenantInput;

const forms = {
  company: <TenantForm initial={tenant} />,
  profile: (
    <ProfileForm email="a@b.test" initialFullName="A" initialAvatarUrl={null} initialLocale="pt-BR" initialTimezone={ZONE} />
  ),
  attendant: (
    <ScheduleDialog
      attendant={{ userId: "u1", name: "Ana", email: null, sectorIds: [], availability: { schedule: SCHEDULE } as never }}
      open
      onOpenChange={vi.fn()}
      onSave={vi.fn()}
      isPending={false}
    />
  ),
  sector: (
    <HorarioDoSetorDialog
      setor={{ id: "s1", name: "Vendas", schedule: SCHEDULE } as never}
      open
      onOpenChange={vi.fn()}
      onSave={vi.fn()}
      isPending={false}
    />
  ),
};

describe("a zone outside the list", () => {
  it.each(Object.keys(forms) as (keyof typeof forms)[])("%s form: comes back after picking another", async (name) => {
    render(<IdiomaProvider locale="pt-BR">{forms[name]}</IdiomaProvider>);
    const user = userEvent.setup();
    const field = screen.getByLabelText("Fuso horário");
    const pick = async (zone: string) => {
      if (field instanceof HTMLSelectElement) return user.selectOptions(field, zone);
      await user.click(field);
      await user.click(await screen.findByRole("option", { name: new RegExp(zone) }));
    };
    const shown = () => (field instanceof HTMLSelectElement ? field.value : field.textContent);
    expect(shown()).toBe(ZONE);
    await pick("Europe/Lisbon");
    expect(shown()).toBe("Europe/Lisbon");
    await pick(ZONE);
    expect(shown()).toBe(ZONE);
  });
});
