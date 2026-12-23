import { describe, expect, it } from "vitest";

import { detectHumanHandoffRequest, ehRespostaDeRobo } from "@/lib/agent-engine/agent/human-handoff";
import { checkG1 } from "@/lib/ai/handoff/triggers";
import tuned from "@/tests/fixtures/handoff-tuned-phrases.json";

// The fixture holds the phrases the rules were written with, so it guards against regressions
// and proves nothing about new phrases: `handoff-unseen-phrases.test.ts` measures those.
// Kinds: P request, F refusal, N ordinary, R bot, M a person who quotes a menu or a bot.

const rows = (kind: string) => (tuned as [string, string, string][]).filter((row) => row[1] === kind).map((row) => [row[0], row[2]] as const);
const handsOver = (text: string) => detectHumanHandoffRequest(text) && !ehRespostaDeRobo(text);

describe("one phrase at a time", () => {
  it.each(rows("P"))("%s request: %s", (_language, phrase) => {
    expect(handsOver(phrase), "engine").toBe(true);
    expect(checkG1(phrase), "legacy worker").toBe(true);
  });
  it.each(rows("F"))("%s refusal: %s", (_language, phrase) => {
    expect(handsOver(phrase)).toBe(false);
  });
  it.each(rows("N"))("%s ordinary: %s", (_language, phrase) => {
    expect(handsOver(phrase)).toBe(false);
  });
  it.each(rows("R"))("%s bot: %s", (_language, phrase) => {
    expect(ehRespostaDeRobo(phrase)).toBe(true);
    expect(checkG1(phrase), "legacy worker").toBe(false);
  });
  it.each(rows("M"))("%s person who quotes a menu: %s", (_language, phrase) => {
    expect(handsOver(phrase)).toBe(true);
  });
});

/** Will, contact and person of each language, combined freely; then the refusal of the same request. */
const GRAMMAR = {
  pt: {
    asks: ["quero", "preciso de", "gostaria de", "posso", "era possível", "queria mesmo", "eu quero é", "como faço para"],
    reaches: ["falar com", "conversar com", "ser atendido por", "entrar em contacto com", "falar agora com"],
    people: ["uma pessoa", "alguém", "um atendente", "o gerente", "um colega vosso", "a vossa equipa", "um humano de verdade", "o responsável"],
    refuses: ["não quero", "não preciso de", "já não quero", "nunca quis nem quero", "não faço questão de"],
  },
  en: {
    asks: ["I want to", "I need to", "can I", "I'd like to", "please let me", "how do I", "is it possible to"],
    reaches: ["speak to", "talk with", "chat with", "get in touch with", "speak directly to"],
    people: ["a person", "someone", "a real human", "your manager", "an agent", "customer service", "one of your team"],
    refuses: ["I don't want to", "I do not need to", "no need to", "I'd never want to"],
  },
  es: {
    asks: ["quiero", "necesito", "me gustaría", "¿puedo", "¿cómo hago para", "prefiero"],
    reaches: ["hablar con", "comunicarme con", "ser atendido por", "conversar ahora con"],
    people: ["una persona", "alguien", "un asesor", "el encargado", "un humano real", "su equipo"],
    refuses: ["no quiero", "no necesito", "no hace falta", "ya no quiero"],
  },
  fr: {
    asks: ["je veux", "je voudrais", "j'aimerais", "puis-je", "est-il possible de", "j'ai besoin de"],
    reaches: ["parler à", "discuter avec", "être mis en relation avec", "parler directement avec"],
    people: ["quelqu'un", "un conseiller", "une vraie personne", "un responsable", "un humain"],
    refuses: ["je ne veux pas", "je n'ai pas besoin de", "je ne souhaite plus"],
  },
};

describe.each(Object.entries(GRAMMAR))("any combination (%s)", (_language, { asks, reaches, people, refuses }) => {
  const combine = (starts: string[]) => starts.flatMap((a) => reaches.flatMap((b) => people.map((c) => `${a} ${b} ${c}`)));

  it("is a request, also after a complaint and without accents", () => {
    for (const phrase of combine(asks)) {
      expect(handsOver(phrase), phrase).toBe(true);
      const typed = `nada funciona aqui, ${phrase} !!`.normalize("NFD").replace(/[\u0300-\u036f]/gu, "").toUpperCase();
      expect(handsOver(typed), typed).toBe(true);
    }
  });

  it("is not one when the request itself is refused", () => {
    for (const phrase of combine(refuses)) expect(handsOver(phrase), phrase).toBe(false);
  });
});

describe("what a negation reaches", () => {
  it.each([
    "não funciona quero falar com um atendente",
    "não consigo falar com um atendente",
    "por que vocês não me passam para um atendente?",
    "não quero falar com um robô",
    "No I want to talk to a person",
    "I can't get through to an agent",
    "no puedo hablar con un asesor",
    "je n'arrive pas à parler à un conseiller",
    "temsilciye ulaşamıyorum",
    "为什么不能转人工",
  ])("a complaint is still a request: %s", (phrase) => {
    expect(handsOver(phrase)).toBe(true);
    expect(checkG1(phrase)).toBe(true);
  });

  it.each([
    "quero falar com atendente não",
    "não precisa me passar para um atendente",
    "não acho que preciso falar com um atendente",
    "prefiro continuar por aqui, sem falar com um atendente",
  ])("a refusal in another place: %s", (phrase) => {
    expect(handsOver(phrase)).toBe(false);
    expect(checkG1(phrase)).toBe(false);
  });
});

it("an ordinary word one letter away from a key word is not a slip", () => {
  for (const phrase of ["quero falhar com pessoal", "I want to walk with a parson", "quiero hallar un agente", "tenho de faltar com a pessoa"]) {
    expect(handsOver(phrase), phrase).toBe(false);
  }
});

it("one typing slip in a key word is forgiven", () => {
  for (const phrase of ["qero flaar com atendnte", "i want to tlak to a persn", "nesecito hablar con un asesro", "je veux paler a un conseilleur"]) {
    expect(handsOver(phrase), phrase).toBe(true);
  }
});

describe("the whole message is read", () => {
  const filler = "o pedido chegou com a caixa aberta e faltava uma peça. ";
  it.each([0, 1_900, 2_100, 3_900, 4_100, 6_000, 20_000])("request after %d characters", (before) => {
    const text = `${filler.repeat(400).slice(0, before)}. Quero falar com o vosso gerente. ${filler.repeat(200)}`;
    expect(handsOver(text)).toBe(true);
    expect(checkG1(text)).toBe(true);
  });
});

describe("hostile text costs little", () => {
  const units = ["ab", "gorusme", "a,", "1、", "falar com ", "quero um atendente nao ", "nao quero falar com ", "bir temsilci ", "我要转", "digite 1 ", "\n1) falar ", "atendnte ", "para para para ", "alguem que ", "temsilci a a a a a a a a ", `${"ab".repeat(6_000)} `];
  it.each(units.map((unit) => [unit.slice(0, 40), unit]))("100k characters of %j", (_label, unit) => {
    const text = `x${unit.repeat(Math.ceil(100_000 / unit.length))}`;
    // The best of three: the machine that runs this does other things too.
    const times = [1, 2, 3].map(() => {
      const started = performance.now();
      detectHumanHandoffRequest(text);
      ehRespostaDeRobo(text);
      return performance.now() - started;
    });
    expect(Math.min(...times)).toBeLessThan(50);
  });
});
