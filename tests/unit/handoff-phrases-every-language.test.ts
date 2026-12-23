import { describe, expect, it } from "vitest";

import { detectHumanHandoffRequest, pedidoEhOpcaoDoMenu, ehMensagemDeRobo } from "@/lib/agent-engine/agent/human-handoff";
import { checkG1, checkG4Legal } from "@/lib/ai/handoff/triggers";

// Asking for a person and naming legal action must be recognised in every language the
// product serves, and ordinary sentences in those languages must not hand the chat over.

const REQUESTS: Record<string, string[]> = {
  pt: [
    "Quero falar com uma pessoa",
    "Quero falar com um humano",
    "Posso falar com alguém?",
    "Quero um atendente",
    "Gostaria de falar com um operador",
    "Passe-me para um colega, por favor",
    "Preciso de falar com um assistente humano",
  ],
  en: [
    "I want to talk to a human",
    "Can I speak to a real person?",
    "Connect me to an agent",
    "Please transfer me to an agent",
    "Could I speak with the manager?",
    "I need a real person",
    "I'd like to chat with someone",
    "Human agent please",
    "talk to a human",
  ],
  es: [
    "Quiero hablar con una persona",
    "Quiero hablar con un asesor",
    "Pásame con un humano",
    "Necesito hablar con alguien",
    "¿Me puede comunicar con un agente?",
    "Puedo hablar con un representante?",
  ],
  fr: [
    "Je veux parler à un conseiller",
    "Je voudrais parler à une personne",
    "Puis-je parler à quelqu'un ?",
    "Passez-moi un humain",
    "Mettez-moi en relation avec un conseiller",
    "J’aimerais parler avec un responsable",
  ],
  tr: [
    "Bir insanla görüşmek istiyorum",
    "Müşteri temsilcisiyle konuşmak istiyorum",
    "Beni bir temsilciye bağlayın",
    "Yetkili biriyle görüşebilir miyim?",
  ],
  zh: ["我想找人工客服", "转人工", "我要跟真人聊", "請幫我轉接真人客服"],
};

const LEGAL: Record<string, string[]> = {
  pt: [
    "Vou falar com o meu advogado",
    "Vou escrever no livro de reclamações",
    "Vou apresentar queixa",
    "Vou levar isto a tribunal",
    "Vou queixar-me à DECO",
  ],
  en: [
    "I will contact my lawyer",
    "I'm going to sue you",
    "We will take legal action",
    "I'll take you to court",
    "I am filing a formal complaint",
    "My attorney will be in touch",
  ],
  es: [
    "Voy a hablar con mi abogado",
    "Los voy a demandar",
    "Voy a poner una denuncia",
    "Voy a ir a Profeco",
    "Quiero el libro de reclamaciones",
    "Tomaré acciones legales",
  ],
  fr: [
    "Je vais contacter mon avocat",
    "Je vais porter plainte",
    "Je vous envoie une mise en demeure",
    "Nous irons au tribunal",
    "Je saisis la DGCCRF",
  ],
  tr: ["Avukatımla görüşeceğim", "Sizi mahkemeye vereceğim", "Dava açacağım", "Tüketici hakem heyetine başvuracağım"],
  zh: ["我会找律师", "我要起诉你们", "我要向消费者协会投诉", "法院见"],
};

const ORDINARY = [
  // lone common words
  "agent", "person", "human", "manager", "court", "demand", "avocat", "queixa", "personne", "persona", "insan", "人工",
  // en
  "I need to talk to my husband first",
  "Our travel agent booked the flight",
  "Is the person on the invoice correct?",
  "I want to speak with someone at home before deciding",
  "I don't want to talk to a person, the chat is fine",
  "Do you have tennis court booking?",
  "Sue will pick it up tomorrow",
  "I need a human resources system",
  // es
  "Voy a hablar con mi esposa",
  "Necesito un agente de viajes para el paquete",
  "Hay mucha demanda este mes",
  "No quiero hablar con una persona, está bien así",
  "Pásame el precio, por favor",
  // fr
  "Je ne veux parler à personne d'autre",
  "Une salade avocat, s'il vous plaît",
  "Je vais en parler à mon mari",
  // pt
  "Vou falar com alguém lá em casa",
  "Quero uma pessoa para limpar a casa",
  "Podem processar o meu pedido hoje?",
  "Qual é a queixa mais comum na primeira consulta?",
  "A decoração fica pronta quando?",
  // tr / zh
  "Bu ürün insan sağlığına zararlı mı?",
  "Bir temsilci ile görüşmek istemiyorum",
  "你们有人工智能吗",
  "请问人工费是多少",
  "我不需要人工客服",
];

describe.each(Object.entries(REQUESTS))("request for a person (%s)", (_lang, phrases) => {
  it.each(phrases)("%s", (phrase) => {
    expect(detectHumanHandoffRequest(phrase), "engine").toBe(true);
    expect(checkG1(phrase), "legacy worker").toBe(true);
  });
});

describe.each(Object.entries(LEGAL))("legal wording (%s)", (_lang, phrases) => {
  it.each(phrases)("%s", (phrase) => {
    expect(checkG4Legal(phrase)).toBe(true);
  });
});

describe("ordinary sentences stay with the assistant", () => {
  it.each(ORDINARY)("%s", (phrase) => {
    expect(detectHumanHandoffRequest(phrase), "engine").toBe(false);
    expect(checkG1(phrase), "legacy G1").toBe(false);
    expect(checkG4Legal(phrase), "legal").toBe(false);
  });
});

describe("cost grows with size, not with its square", () => {
  it.each(["i want to talk to ", "quiero hablar con ", "bir ", "我", "?", "\n1 - "])("repeated %j", (unit) => {
    const text = unit.repeat(20_000);
    const started = performance.now();
    detectHumanHandoffRequest(text);
    checkG1(text);
    checkG4Legal(text);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("a bot on the other side is still recognised", () => {
  it.each([
    "1 - See products\n2 - Talk to an agent",
    "1 - Productos\n2 - Hablar con un asesor",
    "1 - Produits\n2 - Parler à un conseiller",
  ])("menu option is not a request: %s", (menu) => {
    expect(pedidoEhOpcaoDoMenu(menu)).toBe(true);
  });

  it.each([
    "I am a virtual assistant. To talk to a human, wait.",
    "This is an automated message",
    "Soy el asistente virtual de la tienda",
    "Este es un mensaje automático",
    "Je suis l'assistant virtuel",
    "Ceci est un message automatique",
  ])("self-declared automation: %s", (text) => {
    expect(ehMensagemDeRobo(text)).toBe(true);
  });
});
