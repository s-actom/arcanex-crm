import { describe, expect, it } from "vitest";

import { detectHumanHandoffRequest, ehRespostaDeRobo } from "@/lib/agent-engine/agent/human-handoff";
import { checkG4Legal } from "@/lib/ai/handoff/triggers";
import setA from "@/tests/fixtures/handoff-unseen-phrases.json";
import setB from "@/tests/fixtures/handoff-unseen-phrases-2.json";
import setC from "@/tests/fixtures/handoff-unseen-phrases-3.json";
import setD from "@/tests/fixtures/handoff-unseen-phrases-4.json";
import setE from "@/tests/fixtures/handoff-unseen-phrases-5.json";
import setF from "@/tests/fixtures/handoff-unseen-phrases-6.json";

// Each set was committed before the rules were changed for the last time and measured once, so
// the first result of each is what says how the rules do on new phrases. The misses were then
// used to improve the rules: from here on the sets only guard against going back.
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

describe.each(Object.entries({ setA, setB, setC, setD, setE, setF }))("%s", (_name, set) => {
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
