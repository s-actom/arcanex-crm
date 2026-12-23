import { describe, expect, it } from "vitest";

import { matchesHandoffKeyword, palavrasDePassagem } from "@/lib/agent-engine/agent/agent-config";
import { refusesPerson } from "@/lib/ai/handoff/person-request";
import { quietMachineMs } from "@/tests/helpers/quiet-machine-ms";
import { regraDeHoje } from "@/workers/ai-sentiment-worker.pedidos";

/**
 * The words an agent hands over on. The factory list has "atendente", and whoever wrote "não quero
 * falar com atendente" was handed over to one. A word that names a person now reads the refusal;
 * any other word the company chose keeps working wherever it appears.
 */
const FACTORY = palavrasDePassagem(["falar com humano", "atendente", "pessoa real"]);
const handsOver = (text: string, words = FACTORY) => matchesHandoffKeyword(text, words);

describe("a word that names a person", () => {
  it.each([
    "Não quero falar com atendente, só quero o preço",
    "nao quero falar com atendente",
    "Não preciso de atendente, obrigado",
    "não precisa chamar atendente",
    "Não me passa pra atendente não, por favor",
    "não quero atendente",
    "Por favor não me transfira para um atendente",
    "não quero falar com humano, pode ser por aqui",
    "Não preciso falar com uma pessoa real",
    "quero falar com atendente não",
    "não me passa pra atendente",
    "Sem atendente, por favor",
    "dispenso atendente, valeu",
  ])("refused, it does not hand over: %s", (text) => {
    expect(handsOver(text)).toBe(false);
    expect(regraDeHoje([text], FACTORY).humano).toBe(false);
  });

  it.each([
    "atendente",
    "Atendente por favor",
    "quero um atendente",
    "Não quero mais falar com robô, quero atendente",
    "Não é isso. Atendente!",
    "não entendi nada, me passa pro atendente",
    "Não consigo falar com atendente",
    "Por que não me passam para um atendente?",
    "nenhum atendente me respondeu até agora",
    "não apareceu atendente nenhum",
    "vocês não têm atendente?",
    "o atendente não me respondeu",
    "vocês não me passam pra atendente",
    "estou sem atendente",
    "sem atendente não dá",
    "nem atendente vocês têm",
    "Ainda não falei com nenhum atendente",
    "ninguém me passou pro atendente ainda",
    "não quero falar com atendente robô, quero atendente de verdade",
    "Não quero desconto, quero atendente",
    "não resolveu, atendente",
  ])("asked for or missed, it does: %s", (text) => {
    expect(handsOver(text)).toBe(true);
    expect(regraDeHoje([text], FACTORY).humano).toBe(true);
  });

  it.each([
    ["I don't want to talk to an agent, just the price", "agent"],
    ["No quiero hablar con un asesor", "asesor"],
    ["Je ne veux pas parler à un conseiller", "conseiller"],
    ["Não preciso de falar com o gerente", "gerente"],
  ])("the same for a word the company chose, in its language: %s", (text, word) => {
    expect(handsOver(text, [word])).toBe(false);
  });
});

describe("any other word the company chose", () => {
  it.each([
    ["não quero cancelar, só mudar a data", "cancelar"],
    ["Não quero desconto", "desconto"],
    ["não quero cancelar, o atendente é que cancelou", "cancelar"],
    ["não preciso de nota fiscal", "nota fiscal"],
    ["I don't want a refund", "refund"],
    ["não quero falar sobre o contrato", "contrato"],
  ])("still hands over wherever it appears: %s", (text, word) => {
    expect(handsOver(text, [word])).toBe(true);
  });

  it("a refusal of one word does not switch another off", () => {
    expect(handsOver("não quero atendente, quero cancelar", [...FACTORY, "cancelar"])).toBe(true);
  });
});

it("100k characters of refusals cost little", () => {
  const text = "não quero falar com atendente ".repeat(3_500);
  expect(quietMachineMs(50, () => handsOver(text))).toBeLessThan(50);
});

it.each(["", " ", "\u0301"])("a word with nothing in it (%j) refuses nobody", (word) => {
  expect(refusesPerson("não quero falar com atendente", word)).toBe(false);
});
