/**
 * QUEM DESFAZ O VÍNCULO PESSOA↔EMPRESA PELA TELA.
 *
 * A migration 9740 desceu o piso do DELETE de `company_people` para `agent`; a
 * 9713 o devolve a `manager`. A ficha da pessoa e a da empresa mostram "Remover"
 * ao gerente; o atendente e o visualizador não veem um botão que daria 403.
 */
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const auth = vi.hoisted(() => ({ role: "agent" }));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "u-1", is_platform_admin: false, support: false },
    activeOrg: { id: "o-1", role: auth.role },
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { PersonDetailClient } from "@/app/app/people/[id]/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

beforeEach(() => {
  auth.role = "agent";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: {
          person: { id: "p-1", full_name: "Ana Teste", email: null },
          companies: [
            {
              id: "v-1",
              job_title: null,
              is_decision_maker: false,
              companies: { id: "e-1", trade_name: "Empresa X", legal_name: "Empresa X Ltda" },
            },
          ],
          contacts: [],
        },
      }),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function montar() {
  return render(
    createElement(IdiomaProvider, { locale: "pt-BR", children: <PersonDetailClient id="p-1" /> }),
  );
}

describe("Ficha da pessoa › Remover da empresa", () => {
  it("o gerente vê o Remover", async () => {
    auth.role = "manager";
    montar();
    expect(await screen.findByRole("button", { name: "Remover" })).toBeInTheDocument();
  });

  it.each(["agent", "viewer"])("%s não vê o Remover", async (papel) => {
    auth.role = papel;
    montar();
    await screen.findByText("Empresa X");
    expect(screen.queryByRole("button", { name: "Remover" })).toBeNull();
  });
});
