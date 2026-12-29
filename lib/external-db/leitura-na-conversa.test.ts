import { describe, expect, it } from "vitest";

import { decidirLeituraNaConversa, estaEmConversa } from "./leitura-na-conversa";

const colunas = new Set(["id", "telefone"]);

describe("decidirLeituraNaConversa", () => {
  it.each([
    // emConversa, colunaDoCliente, publica, expected
    [false, null, false, "livre"],
    [false, "telefone", false, "livre"],
    [true, "telefone", false, "filtrar"],
    [true, "telefone", true, "filtrar"],
    [true, null, true, "livre"],
    [true, "email", true, "livre"],
    [true, null, false, "recusar"],
    [true, undefined, false, "recusar"],
    [true, "email", false, "recusar"],
    [true, "Telefone", false, "recusar"],
    [true, "Telefone", true, "recusar"],
  ] as const)("in conversation %s, customer column %s, public %s: %s", (emConversa, colunaDoCliente, publica, esperado) => {
    expect(decidirLeituraNaConversa({ emConversa, colunaDoCliente, colunas, colunasReais: [...colunas], publica })).toBe(esperado);
  });
});

describe("decidirLeituraNaConversa: customer column of the real table", () => {
  const decidir = (colunasReais: string[] | undefined, emConversa = true) =>
    decidirLeituraNaConversa({ emConversa, colunaDoCliente: "telefone", colunas: new Set(["id"]), colunasReais, publica: true });

  it("refuses a public table that has the column without releasing it, in any case", () => {
    expect(decidir(["id", "telefone"])).toBe("recusar");
    expect(decidir(["id", "TELEFONE"])).toBe("recusar");
  });

  it("refuses when the real columns are unknown", () => {
    expect(decidir(undefined)).toBe("recusar");
  });

  it("reads a public table that has no such column, and changes nothing outside a conversation", () => {
    expect(decidir(["id"])).toBe("livre");
    expect(decidir(["id", "telefone"], false)).toBe("livre");
  });
});

describe("estaEmConversa", () => {
  it("is the explicit signal of an agent turn, with or without a contact", () => {
    expect(estaEmConversa({ turnoDoAgente: true })).toBe(true);
    expect(estaEmConversa({})).toBe(false);
  });
});
