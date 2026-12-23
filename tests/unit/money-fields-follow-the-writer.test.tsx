/**
 * H5 — every money field reads the amount the way its writer's language writes it.
 *
 * `lib/money.test.ts` proves the reading; this proves that each SCREEN uses it. Three fields
 * had a reading of their own and recorded "15.000" as 15.00 in Brazil too (fee contract, plan
 * price and AI cap, payment received); the goal, the AI limit and the proposal lines were
 * number inputs, which read "15.000" as 15 in every language.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { IDIOMAS, type Idioma } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn(), goal: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: h }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: h.error } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/team/useTeamMembers", () => ({
  useTeamMembers: () => ({ data: { data: [] }, isLoading: false, refetch: vi.fn() }),
}));
vi.mock("@/app/actions/settings/definirMetaMensal", () => ({
  definirMetaMensal: async (input: unknown) => {
    h.goal(input);
    return { ok: true };
  },
}));

import { PlanosDaInstalacao } from "@/app/admin/(protected)/cobranca/_planos";
import { Honorarios } from "@/app/app/honorarios/_client";
import { FormularioDaMeta } from "@/app/app/settings/metas/_form";
import { CardDeCobranca } from "@/components/admin/tenants/CardDeCobranca";
import { BudgetCard } from "@/components/ai/BudgetCard";
import { CampoDeValor } from "@/components/feedback/LeituraDoValor";
import type { BudgetStatus } from "@/lib/ai/budget/check";

beforeAll(() => {
  // What jsdom lacks and the select needs.
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.scrollIntoView ??= () => undefined;
});
beforeEach(() => {
  vi.clearAllMocks();
  for (const m of [h.get, h.post]) m.mockResolvedValue({ data: [] });
  h.patch.mockResolvedValue({ data: BUDGET });
});
afterEach(cleanup);

const byId = (id: string) => document.getElementById(id) as HTMLInputElement;
const write = (input: HTMLInputElement, value: string) => fireEvent.change(input, { target: { value } });
const button = (idioma: Idioma, text: string) => screen.getByRole("button", { name: traduzir(text, idioma) });

function ProposalLine({ sent }: { sent: (cents: number | null) => void }) {
  const [cents, setCents] = useState<number | null>(700);
  return (
    <>
      <CampoDeValor id="line" cents={cents} moeda="BRL" aoMudar={setCents} />
      <button onClick={() => sent(cents)}>save</button>
    </>
  );
}

interface Field {
  name: string;
  screen: ReactElement;
  open?: (idioma: Idioma) => void | Promise<void>;
  input: () => HTMLInputElement;
  save: (idioma: Idioma) => void;
  /** The cents that left the screen, or undefined while nothing left. */
  sent: () => unknown;
}

const PLAN_ID = "cccccccc-0000-4000-8000-000000000001";
const line = vi.fn();
const BUDGET: BudgetStatus = {
  organization_id: PLAN_ID, monthly_limit_cents: 5000, current_month_consumed_cents: 0, pct: 0,
  alarm_threshold_pct: 80, enforcement_mode: "off", enforcement_effective_at: null, enforcement_env: "on",
  blocked_now: false, gasto_incompleto: false, current_period_start: "2026-12-01",
  periodo: { inicio: "2026-12-01T03:00:00+00:00", dia: "2026-12-01", fuso: "America/Sao_Paulo" },
  last_alarm_sent_at: null, updated_at: "2026-12-01T00:00:00.000Z",
};
const body = (call: ReturnType<typeof vi.fn>, field: string) =>
  (call.mock.calls.at(-1)?.[1] as Record<string, unknown> | undefined)?.[field];

const FIELDS: Field[] = [
  {
    name: "fee contract",
    screen: <Honorarios podeGerenciar />,
    input: () => screen.getByTestId("contrato-valor-fixo"),
    save: () => fireEvent.submit(screen.getByTestId("criar-contrato").closest("form")!),
    sent: () => body(h.post, "valor_fixo_cents"),
  },
  {
    name: "plan price",
    screen: <PlanosDaInstalacao planos={[]} />,
    open: () => write(byId("plano-nome"), "Pro"),
    input: () => byId("plano-preco"),
    save: () => fireEvent.submit(byId("plano-preco").form!),
    sent: () => body(h.post, "preco_cents"),
  },
  {
    name: "plan AI cap",
    screen: <PlanosDaInstalacao planos={[]} />,
    open: () => {
      write(byId("plano-nome"), "Pro");
      write(byId("plano-preco"), "50");
    },
    input: () => byId("plano-ia"),
    save: () => fireEvent.submit(byId("plano-ia").form!),
    sent: () => body(h.post, "teto_ia_usd_cents"),
  },
  {
    name: "payment received",
    screen: (
      <CardDeCobranca
        orgId="eeeeeeee-0000-4000-8000-000000000001"
        planos={[{ id: PLAN_ID, nome: "Pro", moeda: "BRL", arquivado_em: null }]}
        assinatura={{
          plano_id: PLAN_ID, estado: "trial", trial_ate: null, prazo_extra_ate: null, provedor: null,
          plano_agendado_id: null, proximo_vencimento: null, pagamento_manual_em: null,
        }}
        suspensaPorCobranca={false}
        rotuloAntigo={null}
      />
    ),
    open: () => write(byId("dia-do-pagamento"), "2026-12-03"),
    input: () => byId("valor-do-pagamento"),
    save: (idioma) => fireEvent.click(button(idioma, "Registrar pagamento")),
    sent: () => body(h.post, "valor_cents"),
  },
  {
    name: "monthly goal",
    screen: <FormularioDaMeta mes="2026-11" metas={[]} moeda="BRL" />,
    // It opens on the number of sales; the goal in money is the other option.
    open: async (idioma) => {
      fireEvent.click(screen.getByRole("combobox", { name: traduzir("Indicador", idioma) }));
      fireEvent.click(await screen.findByRole("option", { name: (n) => n.startsWith(traduzir("Valor vendido", idioma)) }));
    },
    input: () => byId("alvo"),
    save: () => fireEvent.submit(byId("alvo").form!),
    sent: () => (h.goal.mock.calls.at(-1)?.[0] as { alvo?: number } | undefined)?.alvo,
  },
  {
    name: "AI limit",
    screen: (
      <BudgetCard
        isAdmin
        initialData={BUDGET}
      />
    ),
    open: (idioma) => fireEvent.click(button(idioma, "Editar limite")),
    input: () => byId("limit-usd"),
    save: () => fireEvent.submit(byId("limit-usd").form!),
    sent: () => body(h.patch, "monthly_limit_cents"),
  },
  {
    name: "proposal line",
    screen: <ProposalLine sent={line} />,
    input: () => byId("line"),
    save: () => fireEvent.click(screen.getByText("save")),
    sent: () => line.mock.calls.at(-1)?.[0],
  },
];

async function show(field: Field, idioma: Idioma) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <IdiomaProvider locale={idioma}>{field.screen}</IdiomaProvider>
    </QueryClientProvider>,
  );
  await field.open?.(idioma);
}

const CASES = FIELDS.flatMap((field) => IDIOMAS.map((idioma) => [field.name, idioma, field] as const));

describe("each money field follows its writer", () => {
  it.each(CASES)("%s, in %s: thousands are thousands", async (_name, idioma, field) => {
    await show(field, idioma);
    write(field.input(), idioma === "en" || idioma === "zh-CN" ? "15,000" : "15.000");
    expect(screen.queryByRole("alert")).toBeNull();
    field.save(idioma);
    await waitFor(() => expect(field.sent()).toBe(1500000));
  });

  it.each(CASES)("%s, in %s: what cannot be read is refused with a message", async (_name, idioma, field) => {
    await show(field, idioma);
    write(field.input(), "15.00.0");
    expect(screen.getByRole("alert").textContent).toBe(
      traduzir("Não deu para ler este valor. Escreva assim: {exemplo}", idioma).replace(
        "{exemplo}",
        new Intl.NumberFormat(idioma, { minimumFractionDigits: 2 }).format(15000),
      ),
    );
    field.save(idioma);
    await Promise.resolve();
    // The proposal line goes back to the amount it had; every other field sends nothing.
    expect(field.sent()).toBe(field.name === "proposal line" ? 700 : undefined);
  });

  it("leaving a proposal line that cannot be read brings its amount back, and says so", async () => {
    await show(FIELDS.at(-1)!, "pt-BR");
    write(byId("line"), "15.00.0");
    fireEvent.blur(byId("line"));
    expect(byId("line").value).toBe("7.00");
    expect(h.error).toHaveBeenCalledTimes(1);
  });
});

describe("no screen reads money by itself", () => {
  const files = ["app", "components"].flatMap((root) =>
    (readdirSync(root, { recursive: true }) as string[])
      .filter((f) => f.endsWith(".tsx") && !f.includes(".test."))
      .map((f) => join(root, f)),
  );
  const OWN_READING = /Number\((?:\w+|\w+\.target\.value|[^\n]*replace\(",", "\."\))\)\s*\*\s*100\b/;

  it("typed text is never multiplied by a hundred outside the shared reading", () => {
    expect(OWN_READING.test('Math.round(Number(valor.replace(",", ".")) * 100)')).toBe(true);
    expect(OWN_READING.test("Math.round(Number(e.target.value) * 100)")).toBe(true);
    expect(files.filter((f) => OWN_READING.test(readFileSync(f, "utf8")))).toEqual([]);
  });
});
