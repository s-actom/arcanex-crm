import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Honorarios } from "./_client";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useMoedaDaOrgAtiva: () => "BRL" }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("./_parcelas", () => ({
  Parcelas: ({ contratoId }: { contratoId: string }) => <div data-testid="parcelas-abertas">{contratoId}</div>,
}));

const CONTRACT = {
  id: "c-1",
  lead_id: null,
  modelo: "fixo",
  valor_fixo_cents: 10000,
  percentual_exito: null,
  repasse_advogado_pct: null,
  created_at: "2026-03-10T12:00:00.000Z",
};

function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Honorarios podeGerenciar />
    </QueryClientProvider>,
  );
}

const field = (name: string) => screen.getByTestId(`contrato-${name}`);
const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const submit = () => screen.getByTestId("criar-contrato");

beforeEach(() => {
  api.get.mockReset().mockResolvedValue({ data: [] });
  api.post.mockReset().mockResolvedValue({ data: { id: "new" } });
});

describe("the contract form keeps what was typed until the server confirms", () => {
  const typeContract = () => {
    fill("valor-fixo", "100");
    fill("repasse", "30");
    fill("lead-id", "lead-9");
  };

  it("keeps the fields when the server refuses", async () => {
    api.post.mockRejectedValue(new Error("refused"));
    mount();
    typeContract();
    fireEvent.click(submit());
    await waitFor(() => expect(submit()).toBeEnabled());
    expect(field("valor-fixo")).toHaveValue("100");
    expect(field("repasse")).toHaveValue("30");
    expect(field("lead-id")).toHaveValue("lead-9");
  });

  it("locks the fields while saving and clears them only after the answer", async () => {
    const answer = Promise.withResolvers<{ data: { id: string } }>();
    api.post.mockReturnValue(answer.promise);
    mount();
    typeContract();
    fireEvent.click(submit());
    await waitFor(() => expect(field("valor-fixo")).toBeDisabled());
    expect(field("valor-fixo")).toHaveValue("100");
    answer.resolve({ data: { id: "new" } });
    await waitFor(() => expect(field("valor-fixo")).toHaveValue(""));
    expect(field("repasse")).toHaveValue("");
    expect(field("lead-id")).toHaveValue("");
  });
});

describe("an invalid percentage is reported and never sent", () => {
  it.each(["abc", "101", "-1", " ", "1e1"])("lawyer payout %j", (value) => {
    mount();
    fill("valor-fixo", "100");
    fill("repasse", value);
    expect(screen.getByRole("alert")).toHaveTextContent("Informe um percentual de 0 a 100.");
    expect(field("repasse")).toHaveAttribute("aria-invalid", "true");
    expect(submit()).toBeDisabled();
    fireEvent.submit(submit().closest("form")!);
    expect(api.post).not.toHaveBeenCalled();
  });

  it.each(["abc", "101", "0"])("contingency %j", (value) => {
    mount();
    fill("modelo", "exito");
    fill("percentual-exito", value);
    expect(screen.getByRole("alert")).toHaveTextContent("Informe um percentual maior que 0 e até 100.");
    expect(submit()).toBeDisabled();
    fireEvent.submit(submit().closest("form")!);
    expect(api.post).not.toHaveBeenCalled();
  });

  it.each([
    ["", null],
    ["0", 0],
    ["100", 100],
    ["12,5", 12.5],
  ])("accepts lawyer payout %j", async (value, sent) => {
    mount();
    fill("valor-fixo", "100");
    fill("repasse", value);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(submit());
    await waitFor(() => expect(api.post).toHaveBeenCalledOnce());
    expect(api.post.mock.calls[0]![1]).toMatchObject({ repasse_advogado_pct: sent });
  });
});

it("announces that the contracts could not be loaded", async () => {
  api.get.mockRejectedValue(new Error("down"));
  mount();
  expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível carregar os contratos.");
});

describe("the contract list opens from the keyboard", () => {
  it.each(["{Enter}", " "])("a native button opens the installments with %j", async (key) => {
    api.get.mockResolvedValue({ data: [CONTRACT] });
    mount();
    const row = await screen.findByTestId("contrato-c-1");
    const button = row.querySelector("button")!;
    expect(button).not.toBeNull();
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveAccessibleName(/Fixo.*100,00/);
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button.className).toContain("focus-visible:ring-2");
    button.focus();
    await userEvent.setup().keyboard(key);
    expect(screen.getByTestId("parcelas-abertas")).toHaveTextContent("c-1");
    expect(button).toHaveAttribute("aria-pressed", "true");
  });

  it("still opens with a click anywhere on the row", async () => {
    api.get.mockResolvedValue({ data: [CONTRACT] });
    mount();
    fireEvent.click(await screen.findByTestId("contrato-c-1"));
    expect(screen.getByTestId("parcelas-abertas")).toHaveTextContent("c-1");
  });
});
