// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PainelDasCondicoes } from "@/app/app/webhooks/automacoes/[id]/_components/PainelDaCaixa";
import { camposOferecidos, CURATED_FIELDS, RuleEditor } from "@/app/app/webhooks/_components/RuleEditor";
import { AvatarDoContato } from "@/components/contacts/AvatarDoContato";

const h = vi.hoisted(() => ({ capacidades: [] as string[] }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useCapacidadesLigadas: () => h.capacidades,
  useModulosLigados: () => [],
  useActiveOrg: () => ({ orgId: "org-1", role: "admin" }),
  useAuth: () => ({ activeOrg: { orgId: "org-1", role: "admin" }, user: { id: "u-1" } }),
  usePermission: () => true,
}));
vi.mock("@/hooks/webhooks/useWebhookSources", async (original) => ({
  ...(await original<object>()),
  usePipelines: () => ({ data: { data: [] } }),
  usePipelineStages: () => ({ data: { data: { stages: [] } } }),
  useWebhookSources: () => ({ data: { data: [] } }),
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(async () => ({ data: [] })), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn() },
}));

// Radix Select needs these browser APIs, which jsdom lacks.
window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.releasePointerCapture = vi.fn();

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

describe("the two editors, mounted without the hospitality module (E07)", () => {
  const FUNIL = "Funil do negócio";
  const condicao = (field: string) => ({ field, op: "eq" as const, value: "x" });
  const comQuery = (ui: React.ReactElement) =>
    render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

  async function opcoesDoCampo(campo: HTMLElement) {
    await userEvent.setup().click(campo);
    return screen.getAllByRole("option").map((o) => o.textContent);
  }

  const formulario = (field: string) =>
    comQuery(
      <RuleEditor
        open
        onOpenChange={() => {}}
        rule={{ id: "r-1", name: "Regra", trigger_event: "lead.won", conditions: [condicao(field)], actions: [] } as never}
      />,
    );
  const campoDoFormulario = (texto: string) =>
    screen.getAllByRole("combobox").find((c) => c.textContent === texto)!;

  const visual = (field: string) =>
    comQuery(
      <PainelDasCondicoes
        dados={{ kind: "condicoes", linhas: [condicao(field)] }}
        evento="lead.won"
        onLinhas={() => {}}
      />,
    );
  const rotulo = (value: string) => CURATED_FIELDS["lead.won"].find((f) => f.value === value)!.label;

  it("form: a rule without it is not offered the funnel", async () => {
    formulario("lead.title");
    expect(await opcoesDoCampo(campoDoFormulario(rotulo("lead.title")))).not.toContain(FUNIL);
  });

  it("form: a saved rule that uses it keeps it", async () => {
    formulario("lead.pipeline_id");
    expect(await opcoesDoCampo(campoDoFormulario(FUNIL))).toContain(FUNIL);
  });

  it("visual editor: a rule without it is not offered the funnel", async () => {
    visual("lead.title");
    expect(await opcoesDoCampo(screen.getByRole("combobox", { name: "Campo" }))).not.toContain(FUNIL);
  });

  it("visual editor: a saved rule that uses it keeps it", async () => {
    visual("lead.pipeline_id");
    expect(await opcoesDoCampo(screen.getByRole("combobox", { name: "Campo" }))).toContain(FUNIL);
  });
});
