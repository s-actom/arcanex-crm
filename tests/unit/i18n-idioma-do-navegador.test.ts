import { describe, expect, it } from "vitest";

import { IDIOMA_PADRAO, idiomaDelNavegador, normalizarIdioma } from "@/lib/i18n/idiomas";

describe("idiomaDelNavegador", () => {
  it("variantes regionais do espanhol viram es", () => {
    expect(idiomaDelNavegador(["es-MX", "es", "en"])).toBe("es");
    expect(idiomaDelNavegador(["es-419"])).toBe("es");
  });

  it("francês de qualquer região vira fr", () => {
    expect(idiomaDelNavegador(["fr-CA", "en"])).toBe("fr");
    expect(idiomaDelNavegador(["de", "fr-FR"])).toBe("fr");
  });

  it("uses one Dutch locale for Belgium and the Netherlands", () => {
    expect(idiomaDelNavegador(["nl-BE", "fr-BE"])).toBe("nl");
    expect(idiomaDelNavegador(["nl-NL", "en"])).toBe("nl");
    expect(normalizarIdioma("nl")).toBe("nl");
    expect(normalizarIdioma("nl-BE")).toBe(IDIOMA_PADRAO);
  });

  it("mantém português do Brasil", () => {
    expect(idiomaDelNavegador(["pt-BR", "pt", "en"])).toBe("pt-BR");
  });

  it("usa o primeiro idioma servido na ordem do navegador", () => {
    expect(idiomaDelNavegador(["en-US", "es-AR"])).toBe("en");
  });

  it("cai no padrão sem idioma servido ou com lista vazia", () => {
    expect(idiomaDelNavegador(["de-DE", "it"])).toBe(IDIOMA_PADRAO);
    expect(idiomaDelNavegador([])).toBe(IDIOMA_PADRAO);
  });
});
