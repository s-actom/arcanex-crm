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
  // What was looked at, or what is missing, is not what somebody will do.
  "Oi, Alex. Entendo a preocupação, já que era para ter chegado ontem. Não tenho aqui a informação sobre o pedido 4821. Quer que eu passe para alguém da equipe verificar?",
  "Já procurei o pedido e ele não aparece aqui. Quer que eu passe para alguém verificar?",
  "Verifiquei no sistema e não achei o seu cadastro. Posso passar para a equipe ver isso?",
  "Estou sem acesso às entregas por aqui. Quer que alguém da equipe dê uma olhada?",
  "Fico sem essa informação daqui — quer que eu chame alguém da equipe agora?",
  "O prazo já passou; quer que eu peça para a equipe conferir o que houve?",
  "Consultei a agenda e está sem horários hoje - posso pedir para alguém da equipe te ligar?",
  "Já verificamos e não temos esse modelo. Quer que eu chame alguém da equipe?",
  "Já temos o seu cadastro, mas não vejo o pedido. Quer que eu passe para a equipe?",
  "Encontrei dois pedidos no seu nome. Quer que eu encaminhe para a equipe verificar qual atrasou? 😊",
  "Já vi que a morada está certa; prefere que chame um colega?",
  "I checked, and I don't have stock information here - shall I ask a colleague to confirm?",
  "Before I pass this to our team, could you tell me your order number?",
  "Lo siento, ya tendría que haber llegado — ¿quiere que avise a un compañero?",
  "Antes de pasar tu caso al equipo, ¿me dices el número de pedido?",
  "J'ai regardé, le stock n'est pas indiqué ; puis-je demander à un collègue de vérifier ?",
  "Bu bilgi bende yok — ekibimize sorayım mı?",
  "我可以请同事确认，您需要吗？",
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
  // A dash, a semicolon or an opening mark parts them as a comma does.
  "Vou passar para alguém da equipe — mais alguma coisa?",
  "Não achei o pedido; vou pedir para a equipe verificar. Quer saber mais alguma coisa?",
  "I'll pass this on to our team - anything else?",
  "I'll pass this on to our team — is there anything else I can help with?",
  "Voy a pasar tu consulta al equipo ¿algo más?",
  "Voy a pedir a alguien del equipo que lo revise - ¿te parece?",
  "Je transmets votre demande à un collègue — autre chose ?",
  "Talebinizi ekibimize iletiyorum — başka bir sorunuz var mı?",
  "我帮您转接人工客服——还有其他问题吗？",
  "Before I forget, I'll pass this on to our team, anything else?",
  // The sentence before the offer says what will be done, whatever the verb.
  "Já falei com eles. Quer que eu fale com a equipe de novo?",
  "Vou resolver isso. Quer que eu chame alguém da equipe?",
  // Somebody is said to have it already.
  "Já mandamos para o gerente. Quer que eu chame alguém da equipe?",
  "O gerente já sabe do seu caso. Quer que eu chame alguém da equipe?",
  "Já mandamos o seu caso adiante. Quer que eu chame alguém da equipe?",
  "Estou com o responsável aqui. Quer que eu chame alguém da equipe?",
  "Estamos em contato com o setor. Quer que eu chame alguém da equipe?",
  "Isso está nas mãos do gerente. Quer que eu chame mais alguém da equipe?",
  // Without a comma, what we will do before the question is still said.
  "Antes de continuar vou chamar um colega, ok?",
  "Before we go on I'll pass this to a colleague, ok?",
  "Antes de seguir voy a pasar tu consulta a un compañero, ¿vale?",
  "Avant de continuer je vais transmettre votre demande à un collègue, d'accord ?",
  "我会尽可能快地请同事处理，好吗？",
  // Said in passing, while something else is asked.
  "Pode dar-me o número da encomenda enquanto chamo um colega?",
  "Could you share your order number while I get a colleague to look into it?",
  "¿Me das el número de pedido mientras aviso a un compañero?",
  "Pouvez-vous me donner votre numéro pendant que je transmets la demande à l'équipe ?",
  "Quer que eu passe para o gerente, que te liga ainda hoje?",
];

describe("an offer of a person is not a promise of one", () => {
  it.each(OFFERS)("the customer decides: %s", (text) => {
    expect([detectHumanPromise(text), detectHumanHandoffPromise(text)]).toEqual([false, false]);
  });
  // Somebody unnamed already has it, or will come back: the offer beside it leaves nothing to decide.
  it.each([
    "Estão resolvendo o seu caso.",
    "Já estão resolvendo o seu caso.",
    "Estou vendo isso com o gerente.",
    "Vai ficar resolvido hoje.",
    "Resolvem isso ainda hoje.",
    "Em instantes te atendem.",
    "Em breve te ligam.",
    "Vão te ligar hoje.",
    "Abriram um chamado.",
    "Foi aberto um chamado.",
  ])("somebody is at it: %s", (text) => {
    expect(detectHumanPromise(`${text} Quer que eu chame alguém da equipe?`)).toBe(true);
  });
  it.each([
    "Já recebemos o seu comprovante.",
    "A loja fica aberta até às 18h.",
    "Eles atendem de segunda a sexta.",
    "O sistema resolve isso sozinho.",
    "Os planos vão de 50 a 100 euros.",
  ])("nobody is: %s", (text) => {
    expect(detectHumanPromise(`${text} Quer que eu chame alguém da equipe?`)).toBe(false);
  });
  it.each(PROMISES)("a promise, whatever is asked after it: %s", (text) => {
    expect(detectHumanHandoffPromise(text)).toBe(true);
  });
});
