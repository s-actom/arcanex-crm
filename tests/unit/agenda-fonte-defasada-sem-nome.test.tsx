/**
 * 9804: a colleague receives no provider for someone else's calendar, so the warning names none.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { PainelDeMarcacao } from "@/components/agenda/PainelDeMarcacao";

afterEach(cleanup);

const AGORA = new Date("2026-09-15T12:00:00");

it("one stale source without a name shows the neutral warning", () => {
  render(
    <PainelDeMarcacao
      ancora={AGORA}
      agora={AGORA}
      responsavel={{ id: "dona", nome: "Ana", trilha: 1 }}
      fuso="America/Sao_Paulo"
      horariosPorDia={{}}
      fontesDefasadas={[{ nome: null, desde: null }]}
      onConfirmar={vi.fn(async () => undefined)}
    />,
  );

  const texto = screen.getByTestId("painel-de-marcacao").textContent;
  expect(texto).toContain("Uma agenda conectada não está atualizando.");
  expect(texto).not.toContain("Google");
  expect(texto).not.toContain("null");
});
