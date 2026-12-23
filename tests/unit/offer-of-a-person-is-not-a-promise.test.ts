import { describe, expect, it } from "vitest";

import { detectHumanHandoffPromise, detectHumanPromise } from "@/lib/agent-engine/guardrails/human-promise";

/**
 * Without an answer, our texts ask the model to offer a person. Read as a promise, the offer was held
 * back and the customer was handed over without having said yes (measured with a real model).
 */
const OFFERS = [
  "Não tenho aqui a informação sobre o pedido 4821. Quer que eu passe para alguém da equipe verificar?",
  "Não encontrei o seu pedido, quer que eu chame alguém da equipe?",
  "O plano anual custa 100 euros. Posso pedir para alguém da equipe confirmar o desconto?",
  "Não consigo ver a agenda daqui. Quer que alguém da equipe confirme o horário com você?",
  "Não tenho essa informação confirmada. Queres que peça a alguém da equipa para confirmar?",
  "Daqui não vejo o stock. Quer que passe o seu pedido a um colega?",
  "I don't have that information. Would you like me to pass this to someone on our team?",
  "I can't see your order from here. Shall I ask a colleague to check, so you get a sure answer?",
  "No tengo esa información. ¿Quieres que pase tu consulta a alguien del equipo?",
  "No veo tu pedido, ¿puedo pedir a un compañero que lo revise?",
  "Je n'ai pas cette information. Voulez-vous que je transmette votre demande à un collègue ?",
  "Je ne vois pas votre commande, puis-je demander à quelqu'un de l'équipe de vérifier ?",
  "Bu bilgiye sahip değilim. Talebinizi ekibimize iletmemi ister misiniz?",
  "我这边没有这个信息。需要我帮您转接人工客服吗？",
];
const PROMISES = [
  "Vou passar para alguém da equipe. Mais alguma coisa?",
  "Vou passar para alguém da equipe, mais alguma coisa?",
  "Vou chamar alguém da equipe, pode ser?",
  "Já passei o pedido para a equipe. Quer que eu chame alguém agora?",
  "Não encontrei o pedido. Vou pedir para a equipe verificar. Quer que eu chame alguém?",
  "Vou passar o seu pedido a um colega. Queres que peça mais alguma coisa a alguém?",
  "I'm passing this to a colleague. Anything else?",
  "I'll pass this on to our team, is there anything else?",
  "Voy a pasar tu consulta a alguien del equipo. ¿Algo más?",
  "Voy a pasar tu consulta a alguien del equipo, ¿necesitas algo más?",
  "Je transmets votre demande à un collègue. Autre chose ?",
  "Je transmets votre demande à un membre de l'équipe, d'accord ?",
  "Talebinizi ekibimize iletiyorum. Başka bir sorunuz var mı?",
  "Talebinizi ekibimize iletiyorum, başka bir sorunuz var mı?",
  "我帮您转接人工客服。还有其他问题吗？",
  "我帮您转接人工客服，好吗？",
];

describe("an offer of a person is not a promise of one", () => {
  it.each(OFFERS)("the customer decides: %s", (text) => {
    expect([detectHumanPromise(text), detectHumanHandoffPromise(text)]).toEqual([false, false]);
  });
  it.each(PROMISES)("a promise, whatever is asked after it: %s", (text) => {
    expect(detectHumanHandoffPromise(text)).toBe(true);
  });
});
