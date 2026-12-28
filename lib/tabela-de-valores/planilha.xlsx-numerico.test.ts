import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { parseImportFile } from "@/lib/planilha/ler-arquivo";
import { lerPlanilhaDaTabelaDeValores } from "@/lib/tabela-de-valores/planilha";

/** Headers and code/description are text cells; the two price cells are raw `<c>` XML. */
async function ler(partida: string, limite: string, codigo = `<c t="inlineStr"><is><t>AB1</t></is></c>`) {
  const texto = (t: string) => `<c t="inlineStr"><is><t>${t}</t></is></c>`;
  const aba =
    `<worksheet><sheetData><row>${["codigo", "descricao", "valor de partida", "valor limite"].map(texto).join("")}</row>` +
    `<row>${codigo}${texto("Consulta")}${partida}${limite}</row></sheetData></worksheet>`;
  const zip = zipSync({
    "xl/workbook.xml": strToU8(`<workbook><sheets><sheet r:id="rId1"/></sheets></workbook>`),
    "xl/worksheets/sheet1.xml": strToU8(aba),
  });
  const lido = await parseImportFile(
    zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) as ArrayBuffer,
    "tabela.xlsx",
  );
  if (!lido.ok) throw new Error(lido.error);
  const leitura = lerPlanilhaDaTabelaDeValores(lido.sheet);
  if ("erro" in leitura) throw new Error(leitura.erro);
  return { sheet: lido.sheet, ...leitura };
}

const numero = (v: string) => `<c><v>${v}</v></c>`;
const texto = (v: string) => `<c t="inlineStr"><is><t>${v}</t></is></c>`;
const valores = async (v: string) => {
  const r = await ler(numero(v), numero(v));
  return r.itens[0]?.item.valor_brl_partida_cents ?? r.fora[0]?.codigo;
};

describe("price table — numeric XLSX cells are not ambiguous", () => {
  it.each([
    ["45.375", 4_538],
    ["1.234", 123],
    ["1299.9000000000001", 129_990],
    ["1299.9000000000003", 129_990],
    ["0.30000000000000004", 30],
    ["1.005", 101],
    ["45", 4_500],
  ])("reads the number %s as %i cents", async (v, cents) => {
    expect(await valores(v)).toBe(cents);
  });

  it("refuses a negative number", async () => {
    expect(await valores("-5")).toBe("valor_invalido");
  });

  it("keeps the text rule for a text cell", async () => {
    const r = await ler(texto("45.375"), texto("45.375"));
    expect(r.itens[0]?.item.valor_brl_partida_cents).toBe(4_537_500);
  });

  it("does not add digits or decimals to a numeric code", async () => {
    const r = await ler(numero("10"), numero("10"), numero("1.1222333000181E+13"));
    expect(r.sheet.rows[0]![0]).toBe("11222333000181");
    expect(r.itens[0]?.item.codigo).toBe("11222333000181");
  });
});
