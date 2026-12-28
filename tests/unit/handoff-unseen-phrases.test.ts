import { describe, expect, it } from "vitest";

import { detectHumanHandoffRequest, ehRespostaDeRobo } from "@/lib/agent-engine/agent/human-handoff";
import { checkG4Legal } from "@/lib/ai/handoff/triggers";
import setA from "@/tests/fixtures/handoff-unseen-phrases.json";
import setB from "@/tests/fixtures/handoff-unseen-phrases-2.json";
import setC from "@/tests/fixtures/handoff-unseen-phrases-3.json";
import setD from "@/tests/fixtures/handoff-unseen-phrases-4.json";
import setE from "@/tests/fixtures/handoff-unseen-phrases-5.json";
import setF from "@/tests/fixtures/handoff-unseen-phrases-6.json";
import setG from "@/tests/fixtures/handoff-unseen-phrases-7.json";

// Each set was committed before the rules changed and measured once, so the first result of each
// is what says how the rules do on new phrases. The misses of sets A to F were then used to
// improve the rules. Those of set G, the last one, were not: they are listed as they came out.
// From here on the sets only guard against going back.
// Kinds: P request, E request with mistakes, I indirect (left to the model), F refusal,
// N ordinary, R bot, T legal threat, L a lawyer or a court named without a threat.

/** What the rules leave to the model. A phrase that starts being recognised leaves this list. */
const LEFT_TO_THE_MODEL = new Set<string>([
  "Quem é que aí me pode atender pessoalmente?",
  "Où sont les vrais gens dans cette boutique ?",
  "cann i talk to an agennt",
  "kiero una persona rreal",
  "pode paxar me pa um operador",
  "need to tak to a persn",
  "passer moi un conseillé",
  "请帮我找各真人",
  // Set G.
  "Precisava que me ligassem da loja",
  "Não há aí ninguém que me ajude?",
  "qria falar com um colaburador",
  "Vão ouvir falar do meu advogado",
  "Precisava que me ligassem da loja",
  "Consigo falar com o rapaz que veio instalar?",
  "Pode chamar alguém que saiba responder?",
  "I need the store to call me",
  "Isn't there anyone who can sort this out for me?",
  "Could you fetch somebody who knows the answer?",
  "i wnat to speak with an agnet",
  "I'm reporting you to the consumer protection office",
  "Necesito que me llamen de la tienda",
  "¿Puede llamar a alguien que sepa la respuesta?",
  "Écoutez, ça ne va pas, je veux être aidé par quelqu'un",
  "J'ai besoin que le magasin m'appelle",
  "Il n'y a personne qui puisse régler ça ?",
  "Vous pouvez appeler quelqu'un qui connaît la réponse ?",
  "Est-il possible d'être contacté par un consultant ?",
  "je veus parler avec un agant",
  "paser moi une persone",
  "je peu parler a quelqun du suport",
  "Je vous emmène au tribunal pour ça",
  "Mağazadan beni aramalarını istiyorum",
  "Eve gelen teknisyenle görüşebilir miyim",
  "Bunu çözecek kimse yok mu",
  "Müdürle bu işi açıklığa kavuşturmak istiyorum",
  "Avukatımdan haber alacaksınız",
  "这样不行,我要有人来帮我",
  "我需要店里给我打电话",
  "能跟上次来我家的师傅说话吗",
  "能叫个懂的人来吗",
  "请接任工",
  "你们等着收我律师的信吧",
]);

const handsOver = (text: string) => detectHumanHandoffRequest(text) && !ehRespostaDeRobo(text);
const EXPECTED: Readonly<Record<string, readonly [(text: string) => boolean, boolean]>> = {
  P: [handsOver, true],
  E: [handsOver, true],
  F: [handsOver, false],
  N: [handsOver, false],
  R: [handsOver, false],
  T: [checkG4Legal, true],
  L: [checkG4Legal, false],
};

describe.each(Object.entries({ setA, setB, setC, setD, setE, setF, setG }))("%s", (_name, set) => {
  it.each(Object.entries(EXPECTED))("answers every phrase of kind %s", (kind, [decides, expected]) => {
    const wrong = (set as [string, string, string][])
      .filter((row) => row[1] === kind && decides(row[2]) !== expected)
      .map((row) => row[2]);
    expect(wrong).toEqual(wrong.filter((phrase) => LEFT_TO_THE_MODEL.has(phrase)));
  });
});

it("lists as left to the model only what the rules do leave", () => {
  expect([...LEFT_TO_THE_MODEL].filter((phrase) => handsOver(phrase) || checkG4Legal(phrase))).toEqual([]);
});
