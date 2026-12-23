import { describe, expect, it } from "vitest";

import { checkG4Legal } from "@/lib/ai/handoff/triggers";
import { G4_LEGAL_REGEX } from "@/tests/fixtures/handoff-rules-before-every-language";
import tuned from "@/tests/fixtures/handoff-tuned-phrases.json";

// The fixture holds the phrases the rules were written with (T threat, L ordinary sentence with
// a legal word). `handoff-unseen-phrases.test.ts` measures new ones.

const rows = (kind: string) => (tuned as [string, string, string][]).filter((row) => row[1] === kind).map((row) => row[2]);

it.each(rows("T"))("threat: %s", (phrase) => expect(checkG4Legal(phrase)).toBe(true));
it.each(rows("L"))("no threat: %s", (phrase) => expect(checkG4Legal(phrase)).toBe(false));

describe("Brazilian Portuguese threats customers' installations already caught", () => {
  const will = ["vou", "vou ter que", "quero", "vamos", "serei obrigado a", "não vou hesitar em", "minha família vai", "é melhor eu"];
  const acts = [
    "processar vocês", "acionar a justiça", "entrar na justiça", "chamar meu advogado", "contratar um advogado", "ir no procon", "denunciar vocês",
    "abrir uma reclamação no procon", "registrar uma denúncia", "reclamar no reclame aqui", "abrir processo judicial", "ir na defensoria",
    "acionar o ministério público", "levar isso pro juiz", "botar vocês na justiça", "passar pro meu advogado",
  ];
  const before = ["", "não aguento mais, ", "meu pedido não chegou ", "se não resolverem hoje "];
  const after = ["", " amanhã", ", quero meu reembolso", " por danos morais"];

  it("are still caught", () => {
    let compared = 0;
    for (const b of before) for (const w of will) for (const a of acts) for (const end of after) {
      const phrase = `${b}${w} ${a}${end}`;
      expect(G4_LEGAL_REGEX.test(phrase), phrase).toBe(true);
      expect(checkG4Legal(phrase), phrase).toBe(true);
      compared += 1;
    }
    expect(compared).toBe(2_048);
  });
});

describe("a legal word together with a grievance keeps counting", () => {
  it.each(["advogado neles, isso é golpe", "caso pra juizado, fui enganado"])("%s", (phrase) => {
    expect(checkG4Legal(phrase)).toBe(true);
  });
});

it.each([1_900, 2_100, 5_000, 30_000])("a threat after %d characters of ordinary text", (before) => {
  const filler = "a caixa veio aberta e faltava uma peça. ".repeat(1_000);
  expect(checkG4Legal(`${filler.slice(0, before)}. Vou processar vocês. ${filler}`)).toBe(true);
});

it.each(["vou processar ", "meu advogado ", "procon nota ", "avukatim sozlesme ", "我要告", "vou a ", "ja vi "])("100k characters of %j cost little", (unit) => {
  const text = unit.repeat(Math.ceil(100_000 / unit.length));
  const times = [1, 2, 3].map(() => {
    const started = performance.now();
    checkG4Legal(text);
    return performance.now() - started;
  });
  expect(Math.min(...times)).toBeLessThan(50);
});
