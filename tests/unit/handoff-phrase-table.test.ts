import { describe, expect, it } from "vitest";

import { detectHumanHandoffRequest, ehMensagemDeRobo, pedidoEhOpcaoDoMenu } from "@/lib/agent-engine/agent/human-handoff";
import { checkG1, checkG4Legal } from "@/lib/ai/handoff/triggers";
import table from "@/tests/fixtures/handoff-phrase-table.json";

// Columns: language, kind (P clear request, I indirect, N ordinary or refusal, R bot), phrase.
// Indirect wording is left to the model on purpose, so it is not asserted.

const rows = (kind: string) => (table as [string, string, string][]).filter((r) => r[1] === kind);
/** What the turn does: a match that the bot guard recognises goes to the model instead. */
const engineHandsOver = (text: string) =>
  detectHumanHandoffRequest(text) && !pedidoEhOpcaoDoMenu(text) && !ehMensagemDeRobo(text);

it.each(rows("P"))("%s %s passes to a person: %s", (_l, _k, phrase) => {
  expect(engineHandsOver(phrase)).toBe(true);
});

it.each(rows("N"))("%s %s stays with the assistant: %s", (_l, _k, phrase) => {
  expect(detectHumanHandoffRequest(phrase)).toBe(false);
});

it.each(rows("R"))("%s %s bot message does not hand over: %s", (_l, _k, phrase) => {
  expect(engineHandsOver(phrase)).toBe(false);
});

it("a customer numbering their own questions is not a menu", () => {
  expect(engineHandsOver("1. qual o preço?\n2. posso falar com um operador?\nquero falar com uma pessoa")).toBe(true);
});

describe("the legacy worker agrees on refusals added by this product", () => {
  it.each(["不需要转人工", "Je n'ai pas besoin de parler à quelqu'un", "Nunca quiero hablar con una persona"])("%s", (p) => {
    expect(checkG1(p)).toBe(false);
  });
});

describe("hostile text costs little", () => {
  const units = [" ", ", ", "\t ", "preciso ", "preciso  ", "quero falar com ", "i want to talk to ", "no ", "je ne ", "nao ", "我要", "不", "istiyorum ", "1 - ", "a "];
  it.each(units)("100k characters of %j", (unit) => {
    const text = `preciso${unit.repeat(Math.ceil(100_000 / unit.length))}x`;
    // The best of three: the limit is on the rules, not on what else the machine is doing.
    const times = [1, 2, 3].map(() => {
      const started = performance.now();
      detectHumanHandoffRequest(text);
      checkG1(text);
      checkG4Legal(text);
      return performance.now() - started;
    });
    expect(Math.min(...times)).toBeLessThan(50);
  });
});

const THREATS = [
  "vou processar meu pedido não chegou", "Vou processar o pagamento indevido de vocês", "Vou processar a encomenda que não chegou",
  "Vou processar a compradora", "vou processar", "Vou processar vocês", "quero processar essa loja", "vou acionar a justiça", "vou no procon",
  "Los demandaré", "Tomaré medidas legales", "Los voy a llevar a juicio", "Voy a poner una denuncia",
  "Sizi dava edeceğim", "Sizi mahkemeye vereceğim", "Avukatıma danışacağım",
  "我要告你们", "我要起诉你们", "我会找律师",
  "Je vais saisir la justice", "Je vais porter plainte", "I will sue you", "I'm suing your company", "See you in court",
  "Vou levar isto a tribunal", "Vou apresentar queixa", "Vou queixar-me à DECO",
];
const LEGAL_NORMAL = [
  "When will Sue arrive?", "Is Sue your receptionist?", "The tennis match goes to court 3", "Will Sue be there?",
  "Quero comprar a deco da sala", "Quero fazer uma participação no evento", "Mi hijo es juez de fútbol",
  "A juicio de mi médico necesito esto", "O tribunal fica perto da loja?", "Avukatlık bürosu için CRM arıyorum",
  "Podem processar o boleto?", "consegue processar as devoluções?", "Podem processar o reembolso até sexta?",
  "Pode processar a troca do produto?", "A decoração fica pronta quando?", "Hay mucha demanda este mes",
  "Une salade avocat, s'il vous plaît", "Avez-vous des avocats mûrs ?", "我们是律师事务所,想了解你们的系统", "法院附近有停车场吗",
];

it.each(THREATS)("legal threat: %s", (p) => expect(checkG4Legal(p)).toBe(true));
it.each(LEGAL_NORMAL)("not a legal threat: %s", (p) => expect(checkG4Legal(p)).toBe(false));

describe("each bot signal is enough on its own", () => {
  it.each(["Ben sanal asistanım", "Bu otomatik bir mesajdır", "我是智能客服", "这是自动回复"])("self-declared: %s", (p) => {
    expect(ehMensagemDeRobo(p)).toBe(true);
  });
  // One numbered option only: without the instruction this is not a menu.
  it.each([
    "Press the number you want\n1 - Talk to an agent",
    "Marque el número\n1 - Hablar con un asesor",
    "Tapez le numéro\n1 - Parler à un conseiller",
    "Bir numara tuşlayın\n1 - Temsilciye bağlan",
    "请按数字\n1、转人工",
  ])("menu instruction: %s", (p) => {
    expect(pedidoEhOpcaoDoMenu(p)).toBe(true);
  });
});
