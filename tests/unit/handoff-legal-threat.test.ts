import { describe, expect, it } from "vitest";

import { checkG4Legal } from "@/lib/ai/handoff/triggers";
import { G4_LEGAL_REGEX } from "@/tests/fixtures/handoff-rules-before-every-language";
import tuned from "@/tests/fixtures/handoff-tuned-phrases.json";
import { quietMachineMs } from "@/tests/helpers/quiet-machine-ms";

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

describe("the case is already with the lawyer", () => {
  // Installed companies already caught all of these: the regex there took any "advogado".
  const seesIt = [
    "tá vendo isso", "está vendo isso", "tá analisando o caso", "está cuidando disso", "tá sabendo de tudo", "está por dentro",
    "tá com o caso", "está a par de tudo", "tá em cima disso", "viu tudo", "já assumiu", "pegou o caso", "vai cuidar disso",
    "vai resolver isso", "já foi acionado", "tá de olho", "tá montando o caso", "mandou guardar tudo",
  ];
  const handed = ["passei", "mandei tudo", "entreguei o caso", "encaminhei isso", "deixei tudo", "repassei", "levei o caso", "mostrei tudo", "expliquei tudo", "dei"];
  const isWith = ["tá na mão do advogado", "está nas mãos do meu advogado", "tá com meu advogado", "o caso já está com o meu advogado", "isso ficou com a minha advogada", "agora é com meu advogado",
    "agora tá com o advogado", "o advogado já tá vendo isso", "o advogado já foi acionado", "já tem advogado no caso", "a justiça vai resolver isso"];
  const phrases = [
    ...["Advogado meu já", "meu advogado já", "minha advogada", "nosso advogado já", "o meu advogado"].flatMap((who) => seesIt.map((what) => `${who} ${what}`)),
    ...handed.flatMap((what) => ["pro meu advogado", "para a minha advogada", "pro nosso advogado"].flatMap((to) => [`já ${what} ${to}`, `${what} ${to}`])),
    ...isWith,
  ].flatMap((phrase) => [phrase, `não aguento mais, ${phrase}`, `${phrase}, viu`, `${phrase}. Aguardem`]);

  it("is a threat, as it was", () => {
    expect(phrases.length).toBeGreaterThan(400);
    expect(phrases.filter((phrase) => !G4_LEGAL_REGEX.test(phrase)), "the comparison is with what fired").toEqual([]);
    expect(phrases.filter((phrase) => !checkG4Legal(phrase))).toEqual([]);
  });

  it.each([
    // The lawyer reads a paper, which is their work.
    "meu advogado tá vendo o contrato",
    "já passei o contrato pro meu advogado",
    "mandei a proposta pro meu advogado analisar",
    "o contrato está com o meu advogado para revisão",
    "a minuta tá na mão do advogado",
    "já enviei os documentos para o meu advogado",
    "meu advogado já viu a proposta e gostou",
    // The company is a law office, and the lawyer is theirs.
    "o advogado já está vendo meu processo?",
    "o advogado já viu os documentos que mandei?",
    "já passei tudo pro advogado aí na recepção",
    "o processo está com o advogado",
    "já tenho advogado, obrigado",
    "queria saber se o advogado já está com o meu caso",
    "meu advogado já viu isso?",
    // It has not happened.
    "ainda não passei pro meu advogado",
    "meu advogado não está vendo isso",
    "meu marido é advogado e está vendo o jogo",
    "meu advogado também comprou com vocês",
  ])("an ordinary sentence stays ordinary: %s", (phrase) => expect(checkG4Legal(phrase)).toBe(false));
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
  expect(quietMachineMs(50, () => checkG4Legal(text))).toBeLessThan(50);
});
