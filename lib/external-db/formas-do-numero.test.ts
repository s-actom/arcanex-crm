import { describe, expect, it } from "vitest";

import { formasDoNumeroNaColuna, PAISES_DOS_NUMEROS } from "./formas-do-numero";

const formas = (p: string, pais?: string) => formasDoNumeroNaColuna(p, pais).sort();
const iguais = (...v: string[]) => v.sort();

describe("formasDoNumeroNaColuna", () => {
  it("adds the national forms only for the declared country", () => {
    expect(formas("+351912345678", "PT")).toEqual(iguais("+351912345678", "351912345678", "912345678"));
    expect(formas("+34912345678", "ES")).toEqual(iguais("+34912345678", "34912345678", "912345678"));
  });

  it("keeps only the `+` form when the number is of another country", () => {
    expect(formas("+34912345678", "PT")).toEqual(["+34912345678"]);
    expect(formas("+351912345678", "ES")).toEqual(["+351912345678"]);
  });

  it("without a declared country, uses `+` and digits with code from 12 digits up", () => {
    expect(formas("+351912345678")).toEqual(iguais("+351912345678", "351912345678"));
    expect(formas("+34912345678")).toEqual(["+34912345678"]);
  });

  it("matches Brazilian mobiles with and without the ninth digit, both ways", () => {
    const esperado = iguais(
      "+5511999998888", "5511999998888", "11999998888", "011999998888",
      "+551199998888", "551199998888", "1199998888", "01199998888",
    );
    expect(formas("+5511999998888", "BR")).toEqual(esperado);
    expect(formas("+551199998888", "BR")).toEqual(esperado);
  });

  it("leaves a Brazilian landline as it is", () => {
    expect(formas("+551132345678", "BR")).toEqual(iguais("+551132345678", "551132345678", "1132345678", "01132345678"));
  });

  it("adds the trunk zero only where the trunk is zero", () => {
    expect(formas("+31612345678", "NL")).toContain("0612345678");
    expect(formas("+351912345678", "PT")).not.toContain("0912345678");
    expect(formas("+390612345678", "IT")).not.toContain("00612345678");
  });

  it("treats a country outside the table as another country", () => {
    expect(formas("+351912345678", "ZZ")).toEqual(["+351912345678"]);
    expect(PAISES_DOS_NUMEROS).toContain("PT");
  });
});

describe("formasDoNumeroNaColuna: numeric column", () => {
  const numeric = (p: string, pais?: string) => formasDoNumeroNaColuna(p, pais, "bigint").sort();

  it("drops the `+` form when its digits are not an allowed form", () => {
    expect(numeric("+34912345678")).toEqual([]);
    expect(numeric("+34912345678", "BR")).toEqual([]);
  });

  it("keeps it when the digits alone are allowed too", () => {
    expect(numeric("+351912345678")).toEqual(iguais("+351912345678", "351912345678"));
    expect(numeric("+34912345678", "ES")).toEqual(iguais("+34912345678", "34912345678", "912345678"));
  });

  it("leaves out of a PostgreSQL `integer` column what does not fit in it", () => {
    expect(formasDoNumeroNaColuna("+351912345678", "PT", "integer")).toEqual(["912345678"]);
    expect(formasDoNumeroNaColuna("+5511999998888", "BR", "integer").sort()).toEqual(["01199998888", "1199998888"]);
    expect(formasDoNumeroNaColuna("+351912345678", null, "integer")).toEqual([]);
  });

  it.each(["real", "float", "FLOAT4", "BINARY_FLOAT"])("matches nobody in a %j column, which rounds phone numbers", (tipo) => {
    expect(formasDoNumeroNaColuna("+351912345678", "PT", tipo)).toEqual([]);
  });

  it.each(["integer", "numeric", "double precision", "decimal", "NUMBER", "USER-DEFINED", ""])("treats %j as numeric", (tipo) => {
    expect(formasDoNumeroNaColuna("+34912345678", null, tipo)).toEqual([]);
  });

  it.each(["text", "character varying", "character", "varchar", "longtext", "VARCHAR2", "NCHAR", "CLOB"])("treats %j as text", (tipo) => {
    expect(formasDoNumeroNaColuna("+34912345678", null, tipo)).toEqual(["+34912345678"]);
  });
});
