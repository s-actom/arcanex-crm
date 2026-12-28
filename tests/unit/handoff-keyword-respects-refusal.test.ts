import { describe, expect, it } from "vitest";

import { matchesHandoffKeyword, palavrasDePassagem } from "@/lib/agent-engine/agent/agent-config";
import { namesWithoutAsking } from "@/lib/ai/handoff/person-request";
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
    "Sou atendente de farmácia",
    "sou atendente e queria um desconto",
    "Já fui atendente de telemarketing",
    "Trabalho como atendente numa clínica",
    "vaga de atendente ainda está aberta?",
    "Vocês têm vaga para atendente?",
    "o atendente me explicou tudo, obrigado",
    "A atendente Carla me ajudou bastante, obrigada!",
    "Obrigado, a atendente já resolveu",
    "A atendente foi muito simpática",
    "Gostei muito da atendente",
  ])("said about somebody, it does not hand over: %s", (text) => {
    expect(handsOver(text)).toBe(false);
    expect(regraDeHoje([text], FACTORY).humano).toBe(false);
  });

  it.each([
    "Atendente, obrigado",
    "atendente valeu",
    "sou cliente, atendente por favor",
    "era atendente que eu queria",
    "você é atendente?",
    "sou atendente de farmácia, quero falar com atendente",
    "o atendente sumiu",
    "o atendente já me ligou",
    "o atendente disse que ia me ligar e nada",
    "o atendente disse que ia me ligar, obrigado",
    "a atendente foi grossa comigo",
    "o atendente me explicou tudo errado",
    "o atendente me ajudou ontem, obrigado, mas preciso de novo",
    "o atendente resolveu o de ontem, obrigado. E o de hoje?",
    "o atendente resolveu metade, obrigado, falta o resto",
    "o atendente não me ajudou, obrigado",
    "A atendente foi ótima ontem, me passa pra ela de novo",
  ])("said about somebody the customer still needs, it does: %s", (text) => {
    expect(handsOver(text)).toBe(true);
    expect(regraDeHoje([text], FACTORY).humano).toBe(true);
  });

  // Praise undoes the mention it praises. Whatever else the message says still counts, asked
  // outright or not, with or without a comma.
  it.each([
    "Gostei muito do atendente de ontem, deixa eu falar com ele",
    "adorei a atendente, coloca ela na linha",
    "Obrigado, o atendente ligou e caiu a ligação",
    "Gostei muito da atendente deixa eu falar com ela",
    "A atendente foi ótima, volta com ela",
    "A atendente foi ótima, por favor",
    "O atendente me explicou tudo, obrigado. Fico no aguardo dele",
    "o atendente resolveu, valeu, agora surgiu outro problema",
    "o atendente me ajudou o pedido sumiu, obrigado",
    "a atendente foi embora, obrigado",
    "O atendente quase resolveu, obrigado",
    "o atendente resolveu a metade, obrigado",
    "o atendente que me ajudou, obrigado",
    "o atendente me ajudou, obrigado?",
    "o atendente foi ótimo 请叫他来",
  ])("praised and still wanted, it does: %s", (text) => {
    expect(handsOver(text)).toBe(true);
    expect(regraDeHoje([text], FACTORY).humano).toBe(true);
  });

  it.each([
    ["The agent was great, put her on", "agent"],
    ["the agent who helped me, thanks", "agent"],
    ["El asesor me ayudó mucho, gracias, déjame hablar con él", "asesor"],
    ["Gracias, el asesor confirmó y se cortó la llamada", "asesor"],
    ["Le conseiller a été très sympa, laissez-moi lui parler", "conseiller"],
  ])("the same for a word the company chose, praised and still wanted: %s", (text, word) => {
    expect(handsOver(text, [word])).toBe(true);
  });

  it.each([
    "Boa tarde! A atendente foi super atenciosa, nota 10",
    "O atendente já resolveu o problema, obrigado pelo atendimento!",
    "A atendente me ajudou com a troca, muito obrigada",
    "Obrigado pela ajuda, o atendente foi ótimo 😊",
  ])("praised and nothing else, it does not: %s", (text) => {
    expect(handsOver(text)).toBe(false);
    expect(regraDeHoje([text], FACTORY).humano).toBe(false);
  });

  it.each([
    ["I'm an agent at a travel company", "agent"],
    ["The agent explained everything, thanks", "agent"],
    ["Soy asesor de seguros", "asesor"],
    ["El asesor me explicó todo, gracias", "asesor"],
    ["Je suis conseiller dans une banque", "conseiller"],
    ["Le conseiller m'a tout expliqué, merci", "conseiller"],
  ])("the same for a word the company chose: %s", (text, word) => {
    expect(handsOver(text, [word])).toBe(false);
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

it.each(["não quero falar com atendente ", "o atendente me ajudou, obrigado. ", "sou atendente "])("100k characters of %j cost little", (unit) => {
  const text = unit.repeat(Math.ceil(100_000 / unit.length));
  expect(quietMachineMs(50, () => handsOver(text))).toBeLessThan(50);
});

it.each(["", " ", "\u0301"])("a word with nothing in it (%j) refuses nobody", (word) => {
  expect(namesWithoutAsking("não quero falar com atendente", word)).toBe(false);
});
