import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { formasDoNumeroNaColuna, PAISES_DOS_NUMEROS } from "@/lib/external-db/formas-do-numero";

import { FormularioDeConexao } from "./FormularioDeConexao";
import { INDICATIVOS } from "./paises-dos-numeros";

const mocks = vi.hoisted(() => ({ atualizar: vi.fn(), remover: vi.fn() }));

vi.mock("@/lib/i18n/IdiomaProvider", () => ({
  useT: () => (chave: string) => chave,
  useIdioma: () => "pt-BR",
}));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn(), removeQueries: mocks.remover }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/external-db/useConexoesExternas", () => ({
  atualizarConexao: mocks.atualizar,
  criarConexao: vi.fn(),
  conexoesExternasQueryKey: ["lista"],
}));

const conexao = {
  id: "c1",
  label: "Loja",
  host: "banco.meusistema.com",
  port: 5432,
  database_name: "loja",
  username: "leitura",
  ssl_mode: "require",
  enabled: true,
  max_rows: 100,
  max_filters: 5,
  max_response_bytes: 65536,
  customer_key_column: "telefone",
  customer_key_kind: "phone",
  customer_key_country: "PT",
  db_type: "postgres",
} as never;

beforeEach(() => vi.clearAllMocks());

describe("customer column of a connection", () => {
  it("offers only the phone and saves the declared country", async () => {
    const user = userEvent.setup();
    render(<FormularioDeConexao open onOpenChange={() => {}} conexao={conexao} />);

    const pais = screen.getByRole("combobox", { name: "País dos números desta coluna" });
    expect(pais.textContent).toContain("Portugal (+351)");
    expect(pais).toHaveAccessibleDescription(/Sem país, guarde os números com o sinal \+ e o código do país\./);
    expect(screen.queryByText("E-mail do cliente")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Salvar" }));
    for (const lista of ["sources", "receitas"]) {
      expect(mocks.remover).toHaveBeenCalledWith({ queryKey: ["external-db", "connections", "c1", lista] });
    }
    expect(mocks.atualizar.mock.calls[0]![1]).toMatchObject({
      customer_key_kind: "phone",
      customer_key_country: "PT",
    });
  });

  it("has a calling code for every country the server accepts", () => {
    for (const pais of PAISES_DOS_NUMEROS) {
      const codigo = INDICATIVOS[pais];
      expect(formasDoNumeroNaColuna(`+${codigo}912345678`, pais), pais).toContain("912345678");
    }
  });
});
