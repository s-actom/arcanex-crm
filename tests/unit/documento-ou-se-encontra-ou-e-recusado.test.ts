import { describe, expect, it } from "vitest";

import { PAIS_GENERICO, perfilDoPais } from "@/lib/legal/perfil-do-pais";

/**
 * E08. The contact search only looks a document up when the term has two or
 * more digits, so a free-text document with fewer was saved and never found.
 */
const documento = perfilDoPais(PAIS_GENERICO).documento;

describe("free-text document (E08)", () => {
  it.each(["ABCDEF", "PASSPORT-A", "AB-1"])("refuses %s, saying why", (valor) => {
    expect(documento.valida(valor)).toBe(false);
    expect(documento.mensagemInvalido).toMatch(/dois algarismos/);
  });

  it.each(["AB12", "003525392LA042", "12345678"])("accepts %s", (valor) => {
    expect(documento.valida(valor)).toBe(true);
  });
});
