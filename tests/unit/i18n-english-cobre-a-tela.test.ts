import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { varrerChavesDeI18n } from "./helpers/chave-dinamica";

/**
 * English is the default interface language, so every string that reaches a
 * screen must have an English entry. Missing entries silently fall back to
 * Portuguese — invisible in review and obvious to the user.
 */
const RAIZ = path.join(__dirname, "..", "..");
const en = JSON.parse(
  readFileSync(path.join(RAIZ, "lib/i18n/traducoes/en.json"), "utf8"),
) as Record<string, string>;

describe("English covers the interface", () => {
  const scan = varrerChavesDeI18n(["app", "components", "hooks", "lib"]);
  const usadas = [...scan.chaves.keys()];
  const faltando = usadas.filter((chave) => !(chave in en));

  it("a varredura não está vazia", () => {
    expect(scan.arquivosVarridos).toBeGreaterThan(1000);
    expect(usadas.length).toBeGreaterThan(10000);
  });

  it("toda chave usada tem tradução em inglês", () => {
    expect(
      faltando,
      `${faltando.length} chave(s) sem inglês. Acrescente em lib/i18n/traducoes/en.json:\n` +
        faltando.slice(0, 40).join("\n"),
    ).toEqual([]);
  });

  it("nenhuma tradução inglesa é vazia", () => {
    const vazias = Object.entries(en)
      .filter(([, valor]) => typeof valor !== "string" || valor.trim() === "")
      .map(([chave]) => chave);
    expect(vazias).toEqual([]);
  });
});
