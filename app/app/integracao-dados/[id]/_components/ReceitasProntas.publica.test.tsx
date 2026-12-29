import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { InstanciaDeReceita } from "@/lib/external-db/receitas/tipos";

import ReceitasProntas from "./ReceitasProntas";
import { ApiError } from "@/lib/api/types";

const deps = vi.hoisted(() => ({
  estado: { data: undefined as unknown, isError: false, refetch: vi.fn() },
  salvar: vi.fn(),
  preview: vi.fn(),
  aviso: vi.fn(),
  definirDados: vi.fn(),
}));

vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [] }),
  useEtapas: () => ({ data: [] }),
}));
vi.mock("@/hooks/external-db/useReceitasDaConexao", () => ({
  useReceitasDaConexao: () => deps.estado,
  salvarReceitas: deps.salvar,
  previewReceita: deps.preview,
  receitasQueryKey: (id: string) => ["receitas", id],
}));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ setQueryData: deps.definirDados }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: deps.aviso } }));

const MARCA = "Receita pública: pode ser usada nas conversas";
const VER = "Ver o que o cliente poderá ver";

const instancia = (extra: Partial<InstanciaDeReceita> = {}): InstanciaDeReceita => ({
  id: "i1",
  receita: "woocommerce-produtos",
  rotulo: "Produtos",
  descricao: "",
  fixos: { prefixo: "wp_" },
  ativa: true,
  ...extra,
});

function preparar(receita: InstanciaDeReceita) {
  deps.estado.data = { receitas: [receita], updated_at: "v1" };
}

async function editar() {
  const user = userEvent.setup();
  render(<ReceitasProntas connectionId="c1" motor="mysql" canWrite />);
  await user.click(screen.getByRole("button", { name: "Editar" }));
  return user;
}

const marca = () => screen.getByRole("switch", { name: MARCA });
const ligada = () => marca().getAttribute("aria-checked") === "true";
const salvar = () => screen.getByRole("button", { name: "Salvar" });

beforeEach(() => {
  deps.preview.mockResolvedValue({ colunas: ["id", "titulo"], linhas: [], linhas_devolvidas: 0 });
  deps.salvar.mockResolvedValue({ receitas: [] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("public recipe mark", () => {
  it("needs the sample of the saved recipe, then saves the mark", async () => {
    preparar(instancia());
    const user = await editar();
    expect(marca()).toBeDisabled();
    expect(marca()).toHaveAccessibleDescription(/Ligue só se ela mostrar informações/);
    expect(marca()).toHaveAccessibleDescription(/Salve e veja a amostra antes de tornar pública\./);

    await user.click(screen.getByRole("button", { name: VER }));
    expect(deps.preview).toHaveBeenCalledWith("c1", "i1", { limite: 5 });
    expect(screen.getByRole("columnheader", { name: "titulo" })).toBeTruthy();
    expect(
      screen.getByText("Nenhuma linha encontrada. Confira os campos acima antes de tornar pública."),
    ).toBeTruthy();
    expect(screen.queryByText(/Esta receita lê a tabela/)).toBeNull();

    await user.click(marca());
    await user.click(salvar());
    expect(deps.salvar.mock.calls[0]![1][0].publica).toBe(true);
  });

  it("turns the mark off when the fixed values change", async () => {
    preparar(instancia({ publica: true }));
    const user = await editar();
    expect(ligada()).toBe(true);

    await user.type(screen.getByLabelText("Prefixo das tabelas"), "2");
    expect(ligada()).toBe(false);
    expect(marca()).toBeDisabled();
    expect(screen.getByRole("button", { name: VER })).toBeDisabled();

    await user.click(salvar());
    expect(deps.salvar.mock.calls[0]![1][0].publica).toBe(false);
  });

  it("can always be turned off", async () => {
    preparar(instancia({ publica: true }));
    const user = await editar();
    await user.click(marca());
    await user.click(salvar());
    expect(deps.salvar.mock.calls[0]![1][0].publica).toBe(false);
  });

  it("adds a warning for a direct table recipe", async () => {
    preparar(
      instancia({
        receita: "tabela-direta",
        fixos: { tabela: "imoveis", coluna_id: "id", coluna_titulo: "nome", campos: [] },
      }),
    );
    const user = await editar();
    await user.click(screen.getByRole("button", { name: VER }));
    expect(screen.getByText(/Esta receita lê a tabela que você escolheu\./)).toBeTruthy();
  });

  it("sends the version the draft was made from", async () => {
    preparar(instancia({ publica: true }));
    const user = await editar();
    deps.estado.data = { receitas: [instancia()], updated_at: "from-another-tab" };
    await user.click(salvar());
    expect(deps.salvar.mock.calls[0]![2]).toBe("v1");
  });

  it("keeps a mark off after this screen turned it off, even if the new read never arrives", async () => {
    const { registarGravacao } = await import("@/lib/external-db/versao-da-ligacao");
    preparar(instancia({ publica: true }));
    deps.salvar.mockImplementation(async (id: string, receitas: InstanciaDeReceita[], antes: string) => {
      registarGravacao(id, "receitas", antes, "v2");
      return { receitas, updated_at: "v2" };
    });
    const user = await editar();
    await user.click(marca());
    await user.click(salvar());
    expect(deps.definirDados).toHaveBeenCalledWith(["receitas", "c1"], {
      receitas: [expect.objectContaining({ publica: false })],
      updated_at: "v2",
    });

    // The cache still holds the old list: it must go out with the old version, which the server refuses.
    await user.click(screen.getByRole("button", { name: "Editar" }));
    await user.click(salvar());
    expect(deps.salvar.mock.calls[1]![2]).toBe("v1");
  });

  it("removing the recipe being edited closes its draft, so it cannot be saved back", async () => {
    preparar(instancia({ publica: true }));
    deps.salvar.mockImplementation(async (_id: string, receitas: InstanciaDeReceita[]) => {
      deps.estado.data = { receitas, updated_at: "v2" };
      return { receitas, updated_at: "v2" };
    });
    const user = await editar();
    await user.click(screen.getByRole("button", { name: "Remover" }));
    await user.click(screen.getByRole("button", { name: "Sim" }));
    expect(deps.salvar.mock.calls[0]![1]).toEqual([]);
    expect(screen.queryByRole("button", { name: "Salvar" })).toBeNull();
  });

  /** Removes the first recipe and, before the answer, opens the draft at `posicao`. */
  async function removerEAbrir(posicao: number) {
    const outra = instancia({ id: "i2", rotulo: "Outra" });
    deps.estado.data = { receitas: [instancia(), outra], updated_at: "v1" };
    let responder!: () => void;
    deps.salvar.mockImplementation(
      (_id: string, receitas: InstanciaDeReceita[]) =>
        new Promise((resolve) => {
          responder = () => {
            deps.estado.data = { receitas, updated_at: "v2" };
            resolve({ receitas, updated_at: "v2" });
          };
        }),
    );
    const user = userEvent.setup();
    render(<ReceitasProntas connectionId="c1" motor="mysql" canWrite />);
    await user.click(screen.getAllByRole("button", { name: "Remover" })[0]!);
    await user.click(screen.getByRole("button", { name: "Sim" }));
    await user.click(screen.getAllByRole("button", { name: "Editar" })[posicao]!);
    await act(async () => responder());
    expect(deps.estado.refetch).toHaveBeenCalled();
  }

  it("a removal that is still being saved keeps the draft of another recipe", async () => {
    await removerEAbrir(1);
    expect(salvar()).toBeTruthy();
    expect(screen.getByDisplayValue("Outra")).toBeTruthy();
  });

  it("a removal that is still being saved closes the draft of the same recipe", async () => {
    await removerEAbrir(0);
    expect(screen.queryByRole("button", { name: "Salvar" })).toBeNull();
    expect(screen.queryByText("Produtos")).toBeNull();
  });

  it("a removal that fails keeps what was being edited", async () => {
    preparar(instancia());
    deps.salvar.mockRejectedValue(new Error("down"));
    const user = await editar();
    await user.type(screen.getByDisplayValue("Produtos"), " novos");
    await user.click(screen.getByRole("button", { name: "Remover" }));
    await user.click(screen.getByRole("button", { name: "Sim" }));
    expect(screen.getByDisplayValue("Produtos novos")).toBeTruthy();
  });

  it("on a version conflict, warns, closes the draft and reads again", async () => {
    preparar(instancia());
    deps.salvar.mockRejectedValue(new ApiError(409, "external_db_versao_antiga", undefined, "r"));
    const user = await editar();
    await user.click(salvar());
    expect(deps.aviso).toHaveBeenCalledWith(expect.stringContaining("A conexão mudou"));
    expect(deps.estado.refetch).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Salvar" })).toBeNull();
  });
});
