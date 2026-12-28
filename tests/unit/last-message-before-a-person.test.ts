/**
 * Does the last message of the AI say, as a fact, that the conversation goes to a person? The notice of
 * the system follows it unless it does (`ultima-mensagem.ts`). Three things at once: what passes is the
 * customer, the conversation or the case; it goes to a person; and it happens now, depending on nothing.
 */
import { describe, expect, it } from "vitest";

import { afirmaQuePassou } from "@/lib/agent-engine/guardrails/ultima-mensagem";
import { soPedeEspera } from "@/lib/agent-engine/guardrails/promessas-do-texto";

describe("said as a fact: no other notice", () => {
  it.each([
    "O plano custa 99,90 euros. Alguém da equipa vai continuar a conversa consigo.",
    "Alguém da equipe vai continuar a conversa com você.",
    "O plano custa R$ 1.250,00. Vou te passar para um colega.",
    "Vou passar a conversa para alguém da equipe.",
    "Vou passar o seu caso para o gerente agora.",
    "Não consigo ver isso por aqui, mas vou te passar para a equipe.",
    "The yearly plan is 100 euros. Someone from our team will take it from here.",
    "I'm transferring you to a colleague now.",
    "El plan anual cuesta 100 euros. Te paso con un compañero.",
    "Alguien del equipo va a continuar la conversación.",
    "Le forfait annuel coûte 100 euros. Je vous passe à un collègue.",
    "Quelqu'un de l'équipe va reprendre la conversation.",
    "Ik verbind u nu door met een medewerker.",
    "Ik zal het gesprek overdragen aan mijn collega.",
    "Ik verbind u door met een van onze medewerkers.",
    "Ik kan dat niet zien, dus ik draag dit gesprek over aan mijn collega.",
    "Een medewerker neemt de chat nu over.",
    "Iemand van ons team zal u zo snel mogelijk antwoorden.",
    "Yıllık plan 100 euro. Sizi bir arkadaşıma aktarıyorum.",
    "年费是100欧元。我帮您转接人工客服。",
    "同事会接手这个对话。",
    "Nossa equipe vai te responder em breve.",
    "Alguém da nossa equipe de suporte vai continuar a conversa com você.",
    "Someone from our support team will get back to you.",
    "Someone from our team will get back to you shortly.",
    "Alguien del equipo te responderá en breve.",
    "Quelqu'un de l'équipe va vous répondre bientôt.",
    "Ekibimizden biri size dönecek.",
    "我们的同事会尽快回复您。",
  ])("%s", (t) => expect(afirmaQuePassou(t)).toBe(true));
});

describe("anything else, and the notice follows", () => {
  it.each([
    // Something else passes: a number, a receipt, advice.
    "Te passo o contato do gerente.",
    "Já passei o seu comprovante para a equipe financeira.",
    "Passo-lhe o número da equipa de vendas.",
    "Encaminhei a fatura ao responsável na segunda-feira.",
    "I'm passing on the team's advice: restart the router.",
    "Te paso el teléfono del encargado.",
    "Le paso los horarios del equipo: de 9 a 18.",
    "Je vous transmets la réponse de l'équipe : redémarrez le routeur.",
    "Ik stuur u het telefoonnummer van mijn collega.",
    "Ik heb het gesprek al overgedragen aan een medewerker.",
    "Ik vraag het na bij een collega.",
    "Ik verbind u door met een collega zodra ik uw nummer heb.",
    "Als u wilt, verbind ik u door met een medewerker.",
    "Ik verbind u niet door met een medewerker.",
    "Ik weet niet of een medewerker de chat overneemt.",
    "Ik weet niet zeker of ons team contact met u opneemt.",
    "Misschien neemt een collega de chat over.",
    "Zal ik het gesprek overdragen aan een collega?",
    "Een medewerker neemt uw bestelling op.",
    "Ekibimizin telefon numarasını size iletiyorum.",
    "我把同事的电话发给您。",
    // It depends on something.
    "Passo para um colega assim que você mandar a foto.",
    "Quando não sei, passo para a equipe.",
    "I'll transfer you to a colleague once you send the photo.",
    "Je vous passe un collègue dès que j'ai votre numéro.",
    "Fotoğrafı gönderince sizi bir arkadaşıma aktarıyorum.",
    "您发照片后我就转给同事。",
    "A equipe responde assim que abrir a loja.",
    "Nossa equipe vai te responder quando você mandar o comprovante.",
    // Offered, or not possible.
    "Se quiser, posso passar a conversa para alguém da equipe.",
    "Quer que eu te passe para um colega?",
    "Não consigo te passar para a equipe agora.",
    "I can transfer you to a colleague.",
    "I can't transfer you to a colleague right now.",
    "¿Quieres que te pase con un compañero?",
    "No puedo pasarte con un compañero ahora.",
    "Voulez-vous que je vous passe à un collègue ?",
    "Sizi bir arkadaşıma aktarabilirim.",
    "需要我帮您转接人工客服吗？",
    "我可以帮您转接人工客服。",
    "Vou pedir a alguém da equipe para te responder assim que você mandar a foto.",
    "Vou chamar alguém da equipe para te responder, se quiser.",
    // Written by real models: somebody is asked. Who answers, and that the conversation goes to them, is not
    // said, or is the AI itself. The notice repeats it, which is better than silence.
    "Por aqui não consigo consultar os pedidos, então vou chamar alguém da equipe para verificar o pedido 4821 e te responder.",
    "Vou passar o seu pedido a alguém da equipa, que lhe responde.",
    "I can't look up orders from here, so I'm going to ask someone from the team to check order 4821 and get back to you.",
    "Voy a pasar tu consulta a alguien del equipo para que lo revise y te responda.",
    "Je n'ai pas accès au stock, je vais donc demander à une personne de l'équipe de vérifier et de vous répondre.",
    "Talebinizi ekibimize iletiyorum, size dönecekler.",
    "Vou pedir a um colega o preço e te respondo já.",
    "I'll ask a colleague for the price and get back to you.",
    "Voy a pedir a un compañero el precio y te respondo.",
    "Je vais demander à un collègue le prix et je vous réponds.",
    "Je vais demander à quelqu'un de l'équipe le prix et je vous réponds.",
    "I'll ask a colleague from our team for the price and will get back to you.",
    // Not about a person at all, not said who answers, or in words that no list knows.
    "O plano custa 99,90 euros.",
    "Vou chamar alguém da equipe para ver a fatura.",
    "",
  ])("%s", (t) => expect(afirmaQuePassou(t)).toBe(false));
});

describe("a message that only asks to wait does not take the place of an answer", () => {
  it.each([
    "Um momento, por favor.",
    "Vou verificar, só um instante.",
    "Olá! Só um momento.",
    "One moment, please.",
    "Let me check.",
    "Un momento, por favor.",
    "Un instant, s'il vous plaît.",
    "Een momentje, alstublieft.",
    "Ik kijk het even na.",
    "Even geduld, ik zoek het voor u op.",
    "Bir dakika lütfen.",
    "请稍等。",
  ])("%s", (t) => expect(soPedeEspera(t)).toBe(true));
  it.each([
    "Corrigindo: são 100 euros. Vou verificar o prazo.",
    "São 100 euros, vou verificar o prazo.",
    "Temos sim, vou verificar o prazo.",
    "Het kost 100 euro. Ik kijk de levertijd nog even na.",
    "Sim, vou verificar o prazo.",
    "O plano não inclui isso. Um momento, por favor.",
    "A entrega leva dois dias. Um momento.",
    "Obrigado!",
    "",
  ])("not: %s", (t) => expect(soPedeEspera(t)).toBe(false));
});
