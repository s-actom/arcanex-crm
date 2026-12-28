import { describe, expect, it } from "vitest";

import { textoDaEspera } from "./aviso-de-espera";

describe("late reply notice", () => {
  it("speaks the customer's language, by region and then by language", () => {
    const vistos = ["pt-BR", "pt-PT", "es-AR", "en", "fr", "tr", "zh-CN", "nl"].map(textoDaEspera);
    expect(new Set(vistos).size).toBe(8);
    expect(textoDaEspera("PT-pt")).toBe(vistos[1]);
    expect(textoDaEspera("nl-BE")).toBe(textoDaEspera("nl"));
  });

  it("falls back to the default language of the installation, never to nothing", () => {
    for (const idioma of [null, undefined, "", "xx"]) expect(textoDaEspera(idioma)).toBe(textoDaEspera("pt-BR"));
  });

  it("promises no person", () => {
    for (const idioma of ["pt", "pt-pt", "es", "en", "fr", "tr", "zh"])
      expect(textoDaEspera(idioma)).not.toMatch(/equip|pessoa|person|colleague|team|équipe|ekip|同事|人工|团队/i);
  });
});
