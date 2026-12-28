import { describe, expect, it } from "vitest";

import { detectHumanHandoffRequest, ehRespostaDeRobo } from "@/lib/agent-engine/agent/human-handoff";
import { checkG1 } from "@/lib/ai/handoff/triggers";
import { G1_REGEX, engineHandedOver } from "@/tests/fixtures/handoff-rules-before-every-language";

// Whatever the previous rules handed to a person in Brazilian Portuguese is still handed over,
// except a true refusal. The phrases are composed, not picked: complaint + joint + request +
// ending, with and without accents and punctuation. The default run takes one phrase in every
// STRIDE; HANDOFF_EVERY_PHRASE=1 runs all of them.

const STRIDE = process.env.HANDOFF_EVERY_PHRASE === "1" ? 1 : 37;

const TARGETS = ["um atendente", "atendente", "uma pessoa", "um humano", "um consultor", "uma pessoa de verdade", "gente", "um vendedor", "representante", "responsavel", "alguém", "um operador", "o gerente"];
const REQUESTS = [
  ...["quero", "queria", "preciso", "posso", "gostaria de", "tem como", "dá pra", "eu quero", "só quero", "quero muito", "me deixa", "vou querer", "como faço pra", "prefiro", ""].flatMap((will) =>
    ["falar com", "conversar com"].flatMap((contact) => TARGETS.map((target) => `${will} ${contact} ${target}`.trim())),
  ),
  ...["me passa pra", "me transfere para", "me encaminhe para", "me manda pro", "pode me passar pro", "me coloca no"].flatMap((pass) =>
    ["um atendente", "humano", "setor de cobrança", "comercial", "atendimento humano"].map((target) => `${pass} ${target}`),
  ),
  "quero atendimento humano", "preciso de atendimento humano", "prefiro o atendimento humano", "cadê o atendimento humano", "chama o atendimento humano", "pode chamar um atendimento humano",
  "atendente de verdade", "quero atendente", "preciso atendimento", "quero humano", "humano por favor", "atendente por favor", "sai do bot", "não quero robô", "não gosto de bot", "quero gerente", "não quero falar com robô, quero humano",
];
const BEFORE = [
  "", "oi", "bom dia", "tá demorando né", "tá demorando demais", "já faz 3 dias", "vocês não respondem", "ninguém me responde", "não adianta", "não adianta nada", "esse robô não entende nada",
  "não é possível", "não recebi meu pedido", "fiquei 3 dias preso no menu principal", "digitei 1 e nada", "já apertei 2 no menu abaixo", "cansei de mensagem automática", "não sou um robô", "não,",
  "nem sei mais o que fazer", "quero cancelar", "moça", "não quero mais esperar", "não consigo resolver aqui", "não entendi", "não gostei do atendimento", "não funciona", "vc não me ajudou", "nada resolve",
  "não obrigado", "não é isso", "sem resposta até agora", "nunca me atendem", "tentei as opções abaixo", "esse assistente virtual não ajuda", "ainda não chegou",
];
const JOINTS = [", ", " ", ". ", "\n", " e ", " então ", " mas ", "... "];
const AFTER = ["", " por favor", " né", "!!!", " agora", " pq ninguém responde", " não aguento mais", ", não é possível", " urgente", " sobre meu pedido", " aí", " e não com robô", ", é urgente viu", "?"];
const WRITINGS: ((phrase: string) => string)[] = [
  (phrase) => phrase,
  (phrase) => phrase.normalize("NFD").replace(/[\u0300-\u036f]/gu, ""),
  (phrase) => phrase.toUpperCase(),
];

function* composed(): Generator<string> {
  let count = 0;
  for (const before of BEFORE) {
    for (const joint of before === "" ? [""] : JOINTS) {
      for (const request of REQUESTS) {
        for (const after of AFTER) {
          count += 1;
          if (count % STRIDE === 0) yield WRITINGS[(count / STRIDE) % WRITINGS.length]!(`${before}${joint}${request}${after}`);
        }
      }
    }
  }
}

const engineHandsOver = (message: string) => detectHumanHandoffRequest(message) && !ehRespostaDeRobo(message);

describe("what customers had is kept", () => {
  it("engine", () => {
    const lost: string[] = [];
    let compared = 0;
    for (const phrase of composed()) {
      if (!engineHandedOver(phrase)) continue;
      compared += 1;
      if (!engineHandsOver(phrase)) lost.push(phrase);
    }
    expect(compared).toBeGreaterThan(5_000);
    expect(lost).toEqual([]);
  }, 600_000);

  it("legacy worker", () => {
    const lost: string[] = [];
    let compared = 0;
    for (const phrase of composed()) {
      if (!G1_REGEX.test(phrase)) continue;
      compared += 1;
      if (!checkG1(phrase)) lost.push(phrase);
    }
    expect(compared).toBeGreaterThan(4_000);
    expect(lost).toEqual([]);
  }, 600_000);
});
