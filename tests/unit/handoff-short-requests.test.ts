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

describe("an order that comes with a condition is advice to whoever reads it", () => {
  it.each([
    "Estou ausente. Em caso de urgência, chame o responsável.",
    "Em caso de urgência, chame o responsável, por favor.",
    "Se precisar, chama o gerente",
    "Caso precise de ajuda, chame o gerente",
    "Obrigado pelo contato, se for urgente, chame o responsável",
    "Chame o responsável, se for urgente",
    "Qualquer coisa, chama o gerente",
    "Quando chegar à loja, chame o responsável",
    "Para cancelar, chame o gerente.",
    "Para urgências, chame o responsável.",
    "Precisa de ajuda? Chame o gerente!",
    "Se precisar, chame um atendente",
    "If urgent, call the manager.",
    "In case of emergency, call the manager.",
    "To cancel, call the manager",
    "For refunds, call the manager.",
    "Out of office. For anything urgent, call the supervisor.",
    "Need help? Call the manager.",
    "Call the manager, if it is urgent",
    "If you need help, call an agent",
    "Si es urgente, llame al encargado.",
    "En caso de urgencia, llame al responsable",
    "En cas d'urgence, appelez le responsable.",
    "Pour annuler, appelez le gérant",
    "Acil durumda yöneticiyi arayın",
    "Gerekirse müdürü çağırın",
    "如有紧急情况，请联系经理",
    "如需帮助，請聯繫經理",
    "Para cancelar seu plano, chame o gerente",
    "Problema com seu pedido? Chame o gerente",
    "For help Mon to Fri, call the supervisor",
    "Si es fin de mes, llame al encargado",
  ])("does not hand over: %s", (text) => {
    expect(handsOver(text)).toBe(false);
    expect(checkG1(text)).toBe(false);
  });

  it.each([
    "Para com isso, chama o dono",
    "para de enrolar, chama o gerente",
    "Para resolver logo isso, chama o gerente",
    "Tô esperando há duas horas, chama o gerente",
    "Se liga, chama o gerente",
    "Se for pra ficar nisso, chama o gerente",
    "Precisa disso tudo? Chama o gerente",
    "If this is how you treat people, call the manager",
    "Pour la dernière fois, appelez le responsable",
    "Se faz favor, chame o responsável",
    "Chama o gerente, se faz favor",
    "se puder, chama o gerente",
    "Se possível, chame o responsável",
    "Se você não consegue resolver, chama o gerente",
    "se é assim, chama o dono",
    "se eu tiver que esperar mais, chama o gerente",
    "Chama o gerente, se não vou embora",
    "Cadê meu pedido? Chama o gerente!",
    "Quando vão resolver? Chama o gerente",
    "Se precisar eu espero. Chama o gerente",
    "Em caso de urgência, chame o responsável, foi o que me disseram. Quero falar com o responsável!",
    "If you can't help me, call the manager",
    "If possible, call the manager",
    "For God's sake, call the manager",
    "To be honest, call the manager",
    "si no puede ayudarme, llame al encargado",
    "S'il vous plaît, appelez le responsable",
    "Si vous ne pouvez pas m'aider, appelez le responsable",
    "Para cancelar meu plano, chama o gerente",
    "Se meu pedido sumiu, chama o gerente",
    "Se minha conta foi bloqueada, chama o gerente",
    "Chama o gerente, se meu dinheiro sumiu",
    "Se meus dados vazaram, chama o responsável",
    "Tem problema no meu pedido? Chama o gerente",
    "Si mis datos se filtraron, llame al responsable",
    "Pour annuler ma commande, appelez le responsable",
    "Si mon colis est perdu, appelez le responsable",
    "Si mes articles sont cassés, appelez le responsable",
    "çözemiyorsanız müdürü çağırın",
    "你们解决不了，叫你们经理来",
  ])("the customer who asks still is asking: %s", (text) => expect(handsOver(text)).toBe(true));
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

it.each(["you can speak to ", "voce pode falar ", "puede hablar ", "vous pouvez ", "deseja falar com um atendente? ", "chama o ", "se precisar, chama o gerente, ", "humano "])(
  "100k characters of %j cost little",
  (unit) => {
    const text = unit.repeat(Math.ceil(100_000 / unit.length));
    expect(quietMachineMs(50, () => ehRespostaDeRobo(text))).toBeLessThan(50);
  },
);
