import { describe, expect, it } from "vitest";

import { detectHumanHandoffRequest, ehRespostaDeRobo } from "@/lib/agent-engine/agent/human-handoff";
import { checkG1 } from "@/lib/ai/handoff/triggers";
import { quietMachineMs } from "@/tests/helpers/quiet-machine-ms";

/** The shortest requests there are, and the automatic replies that name the same people. */
const handsOver = (text: string) => detectHumanHandoffRequest(text) && !ehRespostaDeRobo(text);

describe("calling somebody in charge needs no please", () => {
  it.each([
    "Chama o gerente", "chama o dono", "Chame o responsável", "chamem o supervisor", "chama teu chefe", "chama logo o gerente",
    "isso é um absurdo, chama o gerente", "Call the manager", "call your supervisor", "This is ridiculous. Call the manager!",
    "Llama al gerente", "llame al encargado", "Appelle le gérant", "Appelez le responsable", "appelez votre patron",
  ])("%s", (text) => {
    expect(handsOver(text)).toBe(true);
    expect(checkG1(text)).toBe(true);
  });

  it.each([
    "Não chama o gerente", "não precisa chamar o gerente", "a gente chama o gerente quando precisa", "o porteiro chama o gerente",
    "já chamei o gerente", "meu chefe chama o gerente toda semana", "chama o meu gerente", "o gerente se chama Paulo",
    "Don't call the manager", "I call the manager every week", "we call the manager when it rains",
    "No llames al gerente", "yo llamo al gerente mañana", "N'appelez pas le responsable", "j'appelle le responsable demain",
  ])("an ordinary sentence or a refusal stays out: %s", (text) => expect(handsOver(text)).toBe(false));
});

describe("the word alone", () => {
  it.each(["Humano", "humano!", "Humana", "human", "Human?", "agent", "Agent.", "agente", "humain", "人工", "人工!", "真人"])("%s", (text) => {
    expect(handsOver(text)).toBe(true);
  });

  it.each(["pessoa", "gerente de vendas", "agente de viagens", "human resources", "recursos humanos", "corpo humano", "travel agent", "人工费", "人工智能", "人工湖"])(
    "what answers another question stays out: %s",
    (text) => expect(handsOver(text)).toBe(false),
  );
});

describe("an automatic reply that names a person", () => {
  it.each([
    "You can speak to a person Monday to Friday",
    "Thank you for your message. You can speak to a person Monday to Friday, 9am to 5pm.",
    "Our office is closed. You can talk to an agent from Monday through Friday.",
    "Obrigado pelo contato! Você pode falar com um atendente de segunda a sexta, das 9h às 18h.",
    "Pode falar com um assistente de segunda a sexta-feira, entre as 9h e as 18h.",
    "Gracias por su mensaje. Puede hablar con un asesor de lunes a viernes.",
    "Merci pour votre message. Vous pouvez parler à un conseiller du lundi au vendredi.",
    "Deseja falar com um atendente? Responda SIM ou NÃO",
    "Quer falar com uma pessoa? Responda SIM ou NÃO.",
    "Would you like to speak to an agent? Reply YES or NO",
    "¿Desea hablar con un asesor? Responda SÍ o NO",
    "Souhaitez-vous parler à un conseiller ? Répondez OUI ou NON",
  ])("does not hand over: %s", (text) => {
    expect(ehRespostaDeRobo(text)).toBe(true);
    expect(handsOver(text)).toBe(false);
    expect(checkG1(text)).toBe(false);
  });

  it.each([
    "Can I speak to a person Monday to Friday?",
    "Your message says I can speak to a person Monday to Friday. It is Tuesday, I want to speak to someone now",
    "Vocês dizem que posso falar com um atendente de segunda a sexta. Hoje é terça, quero falar com um atendente",
    "¿Puedo hablar con un asesor de lunes a viernes?",
    "Quero falar com um atendente. Responda sim ou não",
    "Posso falar com um atendente? Sim ou não?",
    "Tem algum atendente aí? Responda sim ou não",
  ])("a customer who quotes it or asks still is one: %s", (text) => expect(handsOver(text)).toBe(true));

  it.each([
    "Pode me ligar de segunda a sexta",
    "Podem falar comigo de segunda a sexta, das 9h às 18h",
    "Pode falar com meu marido de segunda a sexta",
    "Puede llamarme de lunes a viernes",
    "You can call me Monday to Friday",
    "A loja abre de segunda a sexta?",
    "Quer o azul ou o verde? Responda sim ou não",
  ])("a customer who tells when they are free is not a robot: %s", (text) => expect(ehRespostaDeRobo(text)).toBe(false));
});

it.each(["you can speak to ", "voce pode falar ", "puede hablar ", "vous pouvez ", "deseja falar com um atendente? ", "chama o ", "humano "])(
  "100k characters of %j cost little",
  (unit) => {
    const text = unit.repeat(Math.ceil(100_000 / unit.length));
    expect(quietMachineMs(50, () => ehRespostaDeRobo(text))).toBeLessThan(50);
  },
);
