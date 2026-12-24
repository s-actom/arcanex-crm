/**
 * A entrada "Funis" abre a LISTA de funis, mesmo quando há um só (ECRA-P1).
 *
 * A origem (#5769) passou a redirecionar para o quadro nesse caso; o dono
 * decidiu repor o comportamento do produto. `?lista=1`, que o quadro usa em
 * "Todos os funis", continua a ser um endereço válido da mesma lista.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { requireAuthMock, resolveActiveOrgMock, createClientMock, redirectMock } = vi.hoisted(
  () => ({
    requireAuthMock: vi.fn(),
    resolveActiveOrgMock: vi.fn(),
    createClientMock: vi.fn(),
    redirectMock: vi.fn(),
  }),
);

vi.mock("@/lib/auth/server", () => ({
  requireAuth: requireAuthMock,
  resolveActiveOrg: resolveActiveOrgMock,
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock }));

vi.mock("next/navigation", () => ({ redirect: redirectMock }));

// A lista em si tem o teste dela (`_client.test.tsx`); aqui o que se mede é a
// DECISÃO do servidor — qual tela a rota entrega. O dublê registra quantos
// funis chegaram, para os casos de 0 e 2+ saberem que a lista foi renderizada.
vi.mock("./_client", async () => {
  const { createElement } = await import("react");
  return {
    FunisClient: (props: { funis: unknown[] }) =>
      createElement("div", {
        "data-testid": "lista-de-funis",
        "data-quantidade": props.funis.length,
      }),
  };
});

import KanbanPickerPage from "./page";

const ORG = "11111111-1111-4111-8111-111111111111";

interface FunilDaConsulta {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  position: number;
  is_default: boolean;
  is_client_pipeline: boolean;
  is_archived: boolean;
}

function funil(id: string, extra: Partial<FunilDaConsulta> = {}): FunilDaConsulta {
  return {
    id,
    name: `Funil ${id}`,
    slug: `funil-${id}`,
    description: null,
    position: 0,
    is_default: false,
    is_client_pipeline: false,
    is_archived: false,
    ...extra,
  };
}

/** A consulta da página (`from → select → eq → order`) devolvendo estas linhas. */
function bancoComFunil(funis: FunilDaConsulta[]): void {
  const order = vi.fn().mockResolvedValue({ data: funis, error: null });
  const eq = vi.fn(() => ({ order }));
  const select = vi.fn(() => ({ eq }));
  createClientMock.mockResolvedValue({ from: vi.fn(() => ({ select })) });
}

async function abrirTela() {
  const elemento = await KanbanPickerPage();
  render(elemento);
}

beforeEach(() => {
  redirectMock.mockReset();
  // `redirect()` do Next interrompe a renderização lançando: o dublê faz o
  // mesmo, para o caso de um funil provar que a lista NEM chega a montar.
  redirectMock.mockImplementation((destino: string) => {
    throw new Error(`REDIRECT:${destino}`);
  });
  requireAuthMock.mockResolvedValue({ id: "u-1", idioma: "pt-BR", is_platform_admin: false });
  resolveActiveOrgMock.mockResolvedValue({ orgId: ORG, role: "admin" });
});

afterEach(cleanup);

describe("KanbanPickerPage — a lista é a tela, com qualquer número de funis", () => {
  it.each([
    ["nenhum funil", [], "0"],
    ["um funil vivo", [funil("p-1")], "1"],
    ["um vivo e um arquivado", [funil("p-1"), funil("p-2", { position: 1, is_archived: true })], "1"],
    ["dois funis", [funil("p-1", { is_default: true }), funil("p-2", { position: 1 })], "2"],
  ])("com %s mostra a lista", async (_, funis, quantidade) => {
    bancoComFunil(funis);

    await abrirTela();

    expect(redirectMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("lista-de-funis")).toHaveAttribute("data-quantidade", quantidade);
  });
});
