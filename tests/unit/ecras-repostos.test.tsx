// @vitest-environment jsdom
import { readFileSync } from "node:fs";

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { camposOferecidos, CURATED_FIELDS } from "@/app/app/webhooks/_components/RuleEditor";
import { AvatarDoContato } from "@/components/contacts/AvatarDoContato";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

afterEach(cleanup);

describe("automation condition «Funil do negócio» (E07)", () => {
  const valores = (capacidades: string[], emUso: string[] = []) =>
    camposOferecidos(CURATED_FIELDS["lead.won"], capacidades, emUso).map((f) => f.value);

  it("is hidden from a company without the hospitality module", () => {
    expect(valores([])).not.toContain("lead.pipeline_id");
    expect(valores([])).toContain("lead.title");
  });

  it("is offered with the module", () => {
    expect(valores(["hotelaria"])).toContain("lead.pipeline_id");
  });

  it("stays when a saved rule already uses it", () => {
    expect(valores([], ["lead.pipeline_id"])).toContain("lead.pipeline_id");
  });
});

describe("contact photo actions (ECRA-P9)", () => {
  it("keeps the WhatsApp refresh named, with its text visible from `sm` up", () => {
    render(<AvatarDoContato contactId="c-1" nome="Ana" origem={null} versao={null} podeEditar />);

    const botao = screen.getByRole("button", { name: "Atualizar foto do WhatsApp" });
    expect(botao).toHaveAttribute("title", "Atualizar foto do WhatsApp");
    expect(screen.getByText("Atualizar foto do WhatsApp").className).toContain("max-sm:sr-only");
  });
});

describe("the visual editor offers the same condition fields as the form (E07)", () => {
  it("filters its list through `camposOferecidos`", () => {
    const painel = readFileSync("app/app/webhooks/automacoes/[id]/_components/PainelDaCaixa.tsx", "utf8");
    expect(painel).toContain("camposOferecidos(CURATED_FIELDS[evento as TriggerEvent] ?? []");
  });
});
