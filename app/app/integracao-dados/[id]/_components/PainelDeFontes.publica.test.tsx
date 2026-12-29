import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({
  salvas: { data: undefined as unknown, isLoading: false, isError: false },
  catalogo: { data: [] as unknown, isLoading: false, isError: false, isSuccess: true, refetch: vi.fn() },
  salvar: vi.fn(),
  get: vi.fn(),
  reler: vi.fn(),
  aviso: vi.fn(),
}));

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({
    invalidateQueries: vi.fn(),
    setQueryData: (_k: unknown, dados: unknown) => {
      mocks.salvas = { data: dados, isLoading: false, isError: false };
    },
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: mocks.aviso } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: mocks.get } }));
vi.mock("@/hooks/external-db/useConexoesExternas", () => ({ conexoesExternasQueryKey: ["lista"] }));
vi.mock("@/hooks/external-db/useCatalogoExterno", () => ({ catalogoExternoQueryKey: (id: string) => ["schemas", id] }));
vi.mock("@/hooks/external-db/useFontesDaConexao", () => ({
  fontesQueryKey: (id: string) => ["sources", id],
  salvarFontes: mocks.salvar,
  useFontesDaConexao: () => ({ ...mocks.salvas, refetch: mocks.reler }),
}));
vi.mock("@/hooks/external-db/useCatalogoCompleto", () => ({ useCatalogoCompleto: () => mocks.catalogo }));

import { PainelDeFontes } from "./PainelDeFontes";
import { ApiError } from "@/lib/api/types";

const MARCA = "Tabela pública: qualquer cliente pode ver";
const VER = "Ver o que o cliente poderá ver";
const SALVE = "Salve e veja a amostra antes de tornar pública.";

const tabela = (nome: string, colunas: string[]) => ({
  schema: "public",
  nome,
  tipo: "tabela",
  colunas: colunas.map((c, i) => ({ nome: c, tipo: "text", nulavel: true, posicao: i + 1 })),
  chavePrimaria: ["id"],
  estimativaLinhas: 10,
});

const fonte = (extra: Record<string, unknown> = {}) => ({
  schema: "public",
  tabela: "produtos",
  colunas: ["id", "nome"],
  descricao: "",
  ...extra,
});

function preparar(fontes: unknown[], modo: "all" | "list" = "list") {
  mocks.salvas = { data: { source_mode: modo, sources: fontes, updated_at: "v1" }, isLoading: false, isError: false };
}

async function abrirDetalhes(colunaDoCliente: string | null = "telefone") {
  const user = userEvent.setup();
  const vista = render(
    <PainelDeFontes connectionId="c1" canWrite colunaDoCliente={colunaDoCliente} abertoInicial />,
  );
  const detalhes = screen.queryByRole("button", { name: "Detalhes" });
  if (detalhes) await user.click(detalhes);
  return { user, vista };
}

const caixa = () => screen.getByRole("checkbox", { name: MARCA }) as HTMLInputElement;
const salvar = () => screen.getByRole("button", { name: "Salvar" });
const descricaoDe = (el: HTMLElement) =>
  (el.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.catalogo.data = [tabela("produtos", ["id", "nome", "preco"]), tabela("pedidos", ["id", "telefone"])];
  mocks.get.mockResolvedValue({ data: { colunas: ["id", "nome"], linhas: [{ id: 1, nome: "Camisa" }] } });
  mocks.salvar.mockImplementation(async (_id: string, corpo: object) => ({ ...corpo, updated_at: "v2" }));
});

describe("public table mark", () => {
  it("needs the sample of the saved columns, then saves the mark", async () => {
    preparar([fonte()]);
    const { user } = await abrirDetalhes();

    expect(caixa().disabled).toBe(true);
    expect(descricaoDe(caixa())).toContain("Marque só se a tabela não tiver dados de clientes");
    expect(descricaoDe(caixa())).toContain(SALVE);

    await user.click(screen.getByRole("button", { name: VER }));
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/external-db/connections/c1/tables/public/produtos?limit=5");
    expect(screen.getByText("Campos e amostra (até 5 linhas)")).toBeTruthy();
    expect(screen.getByText(/Qualquer pessoa que falar com o assistente/)).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "nome" })).toBeTruthy();
    expect(screen.queryByText(/Esta receita lê a tabela/)).toBeNull();

    expect(caixa().disabled).toBe(false);
    await user.click(caixa());
    await user.click(salvar());
    expect(mocks.salvar.mock.calls[0]![1].sources[0].publica).toBe(true);
  });

  it("does not take the sample of one table for another whose dotted name reads the same", async () => {
    mocks.catalogo.data = [
      { ...tabela("c", ["id", "nome"]), schema: "a.b" },
      { ...tabela("b.c", ["id", "nome"]), schema: "a" },
    ];
    preparar([fonte({ schema: "a.b", tabela: "c" }), fonte({ schema: "a", tabela: "b.c" })]);
    const user = userEvent.setup();
    render(<PainelDeFontes connectionId="c1" canWrite colunaDoCliente="telefone" abertoInicial />);

    await user.click(screen.getAllByRole("button", { name: "Detalhes" })[0]!);
    await user.click(screen.getByRole("button", { name: VER }));
    expect(caixa().disabled).toBe(false);

    await user.click(screen.getAllByRole("button", { name: "Detalhes" })[1]!);
    expect(caixa().disabled).toBe(true);
  });

  it("turns the mark off when the columns change, and asks for a new sample", async () => {
    preparar([fonte({ publica: true })]);
    const { user } = await abrirDetalhes();
    expect(caixa().checked).toBe(true);

    await user.click(screen.getByRole("checkbox", { name: "preco" }));
    expect(caixa().checked).toBe(false);
    expect(caixa().disabled).toBe(true);

    await user.click(salvar());
    expect(mocks.salvar.mock.calls[0]![1].sources[0].publica).toBe(false);
  });

  it("can always be turned off", async () => {
    preparar([fonte({ publica: true })]);
    const { user } = await abrirDetalhes();
    await user.click(caixa());
    await user.click(salvar());
    expect(mocks.salvar.mock.calls[0]![1].sources[0].publica).toBe(false);
  });

  it("shows what the server stored", async () => {
    preparar([fonte()]);
    mocks.salvar.mockResolvedValue({ source_mode: "list", sources: [fonte({ publica: false })] });
    const { user } = await abrirDetalhes();
    await user.click(screen.getByRole("button", { name: VER }));
    await user.click(caixa());
    await user.click(salvar());
    expect(caixa().checked).toBe(false);
  });

  it("is disabled for a table with the customer column", async () => {
    preparar([fonte({ tabela: "pedidos", colunas: ["id", "telefone"] })]);
    await abrirDetalhes();
    expect(caixa().disabled).toBe(true);
    expect(descricaoDe(caixa())).toContain(
      "Esta tabela identifica o cliente: nas conversas, o assistente só lê as linhas dele.",
    );
    expect(screen.queryByRole("button", { name: VER })).toBeNull();
  });

  it("is disabled while every column, including future ones, is released", async () => {
    preparar([fonte({ colunas: null })]);
    const { user } = await abrirDetalhes();
    await user.click(screen.getByRole("button", { name: VER }));
    expect(caixa().disabled).toBe(true);
    expect(descricaoDe(caixa())).toContain("Para tornar pública, marque só as colunas que o assistente pode ler.");
  });

  it("says when the sample has no rows and when it cannot be read", async () => {
    preparar([fonte()]);
    mocks.get.mockRejectedValueOnce(new Error("down"));
    const { user } = await abrirDetalhes();
    await user.click(screen.getByRole("button", { name: VER }));
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível consultar o banco de origem agora.");
    expect(caixa().disabled).toBe(true);

    mocks.get.mockResolvedValue({ data: { colunas: ["id"], linhas: [] } });
    await user.click(screen.getByRole("button", { name: VER }));
    expect(
      screen.getByText("Nenhuma linha encontrada. Confira os campos acima antes de tornar pública."),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("in the everything mode, explains that only tables with the customer column are read", async () => {
    preparar([], "all");
    await abrirDetalhes();
    expect(screen.getByText(/Para marcar tabelas públicas, use "Só o que eu marcar"/)).toBeTruthy();
  });

  it("sends the version the draft was made from", async () => {
    preparar([fonte({ publica: true })]);
    const { user } = await abrirDetalhes();
    await user.click(caixa());
    mocks.salvas.data = { source_mode: "list", sources: [fonte()], updated_at: "from-another-tab" };
    await user.click(salvar());
    expect(mocks.salvar.mock.calls[0]![1].updated_at).toBe("v1");
  });

  it("on a version conflict, warns, drops the draft and reads again", async () => {
    preparar([fonte({ publica: true })]);
    mocks.salvar.mockRejectedValue(new ApiError(409, "external_db_versao_antiga", undefined, "x", "r"));
    const { user } = await abrirDetalhes();
    await user.click(caixa());
    await user.click(salvar());
    expect(mocks.aviso).toHaveBeenCalledWith(expect.stringContaining("A conexão mudou"));
    expect(mocks.reler).toHaveBeenCalled();
    expect((salvar() as HTMLButtonElement).disabled).toBe(true);
  });

  it("with the everything mode saved, there is nothing to save and no mark is lost", async () => {
    preparar([fonte({ publica: true })], "all");
    const { user } = await abrirDetalhes();
    expect((salvar() as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole("radio", { name: "Só o que eu marcar (recomendado)" }));
    await user.click(salvar());
    expect(mocks.salvar.mock.calls[0]![1].sources[0].publica).toBe(true);
  });

  it("shows objects and lists of the sample as JSON", async () => {
    preparar([fonte()]);
    mocks.get.mockResolvedValue({ data: { colunas: ["id", "nome"], linhas: [{ id: { a: 1 }, nome: ["x"] }] } });
    const { user } = await abrirDetalhes();
    await user.click(screen.getByRole("button", { name: VER }));
    expect(screen.getByRole("cell", { name: '{"a":1}' })).toBeTruthy();
    expect(screen.getByRole("cell", { name: '["x"]' })).toBeTruthy();
  });
});
