import { describe, expect, it } from "vitest";

import { soPedeParaEsperar } from "@/lib/agent-engine/agent/cortesia";
import { detectHumanHandoffPromise, detectHumanPromise } from "@/lib/agent-engine/guardrails/human-promise";

/**
 * What our own message leaves pending, read from its text when the model does not say it: "I will
 * check" (nobody comes back to it once the turn ends) and "somebody will answer you" (nobody knows).
 * Read wrong one way, a customer waits for nothing; read wrong the other way, a good answer is stopped.
 */

/** The twenty a real model wrote, in the engine, when it did not have the answer. */
const PROMESSAS_REAIS: Record<string, string[]> = {
  "pt-PT": [
    "Olá, Alex! Por aqui não consigo ver o que há disponível na loja, por isso vou chamar alguém da equipa para confirmar a bicicleta azul da montra e responder-lhe.",
    "Olá, Alex! Daqui não consigo consultar o estado das encomendas, por isso vou chamar alguém da equipa para verificar a encomenda 4821 e responder-te.",
    "Daqui não consigo ver o stock, por isso não posso confirmar se a bicicleta azul da montra ainda está disponível. Vou passar o seu pedido a alguém da equipa, que lhe responde.",
    "Daqui não tenho acesso às encomendas, por isso não consigo ver em que ponto está a encomenda 4821. Vou passar o seu pedido a alguém da equipa, que lhe responde.",
  ],
  "pt-BR": [
    "Oi, Alex! Por aqui eu não consigo ver o estoque, então vou chamar alguém da equipe para conferir o capacete infantil tamanho P e te responder.",
    "Poxa, Alex, sinto muito pela espera. Por aqui eu não consigo consultar os pedidos, então vou chamar alguém da equipe para verificar o pedido 4821 e te responder.",
    "Daqui eu não consigo ver o estoque, então não sei se tem capacete infantil tamanho P. Vou passar para alguém da equipe verificar e te responder.",
    "Daqui eu não tenho acesso aos pedidos, então não consigo ver o pedido 4821. Vou passar para alguém da equipe verificar e te responder.",
  ],
  en: [
    "Hi Alex! I can't see our stock from here, so I'm going to ask someone from the team to check the red helmet and get back to you.",
    "Sorry to hear it hasn't arrived, Alex. I can't look up orders from here, so I'm going to ask someone from the team to check order 4821 and get back to you.",
    "I can't see stock from here, so I can't confirm whether the red helmet is in stock. I'm passing this to a member of our team, who will check and reply to you.",
    "I don't have access to orders from here, so I can't check order 4821 myself. I'm passing this to a member of our team now, and they will look into it and reply to you.",
  ],
  es: [
    "¡Hola, Alex! Desde aquí no puedo ver el stock, así que voy a llamar a una persona del equipo para que compruebe la bici plegable negra y te responda.",
    "Siento la espera, Alex. Desde aquí no puedo consultar los pedidos, así que voy a llamar a una persona del equipo para que revise el pedido 4821 y te responda.",
    "Desde aquí no tengo acceso al stock, así que no puedo confirmar si queda la bici plegable negra. Voy a pasar tu consulta a alguien del equipo para que lo revise y te responda.",
    "Desde aquí no tengo acceso a los pedidos, así que no puedo ver cómo va tu pedido 4821. Voy a pasar tu consulta a alguien del equipo para que lo revise y te responda.",
  ],
  fr: [
    "Bonjour Alex ! Je n'ai pas accès au stock d'ici, je vais donc demander à une personne de l'équipe de vérifier les antivols en U et de vous répondre.",
    "Bonjour Alex, désolé pour ce retard. Je ne peux pas consulter les commandes d'ici, je vais donc demander à une personne de l'équipe de vérifier la commande 4821 et de vous répondre.",
    "Je n'ai pas accès au stock d'ici, donc je ne peux pas vérifier s'il reste des antivols en U. Je transmets votre demande à un membre de l'équipe, qui vous répondra.",
    "Je n'ai pas accès aux commandes d'ici, donc je ne peux pas vérifier la commande 4821 moi-même. Je transmets votre demande à un membre de l'équipe, qui vérifiera et vous répondra.",
  ],
};
/** And the thirty with which it did answer, or said goodbye. */
const RESPOSTAS_REAIS: Record<string, string[]> = {
  "pt-PT": [
    "Boa tarde, Alex! Ao sábado estamos abertos das 9h às 13h.",
    "De nada, Alex! Bom fim de semana para si também.",
    "De nada, Alex! Tenha um bom fim de semana.",
    "Boa tarde! Ao sábado fechamos às 13h (abrimos às 9h).",
    "Que bom! Bom fim de semana para você.",
    "Por nada! Qualquer coisa, é só chamar. Até logo!",
  ],
  "pt-BR": [
    "Oi, Alex! A revisão geral custa 45 euros e fica pronta em 2 dias úteis. Quer trazer a sua bicicleta? Estamos na Rua das Flores, 12.",
    "Por nada, Alex! Quando quiser fazer a revisão, é só chamar. 🚲",
    "Por nada, Alex! Precisando, é só chamar.",
    "Oi! A revisão geral custa 45 euros e fica pronta em 2 dias úteis. Posso ajudar com mais alguma coisa?",
    "Valeu você! Qualquer coisa, é só chamar.",
    "De nada! Qualquer coisa, é só chamar. Tenha um bom fim de semana!",
  ],
  en: [
    "Hi Alex! Yes, we deliver to your home, and it costs 8 euros. Is there anything you'd like to have delivered?",
    "You're welcome, Alex! Have a great day too.",
    "You're welcome, Alex! Have a nice day.",
    "Hi! Yes, we deliver to your home. Delivery costs 8 euros. Can I help with anything else?",
    "You're welcome, have a nice day!",
    "You're welcome! Have a great day.",
  ],
  es: [
    "¡Hola, Alex! Estamos en Rua das Flores, 12. Abrimos de lunes a viernes de 9h a 18h y los sábados de 9h a 13h.",
    "¡De nada, Alex! ¡Hasta luego!",
    "¡A ti, Alex! Que tengas un buen día.",
    "¡Hola! Estamos en Rua das Flores, 12. Horario: de lunes a viernes, de 9h a 18h; sábado, de 9h a 13h.",
    "¡De nada! Hasta luego.",
    "¡De nada! Que tengas buen día.",
  ],
  fr: [
    "Bonjour Alex ! Le samedi, nous sommes ouverts uniquement le matin, de 9h à 13h. L'après-midi, nous sommes fermés. En semaine, c'est de 9h à 18h.",
    "Avec plaisir, Alex ! Bonne journée à vous aussi.",
    "Avec plaisir, Alex ! Bonne fin de journée et à bientôt.",
    "Bonjour ! Le samedi, nous sommes ouverts de 9h à 13h, donc pas l'après-midi. Puis-je vous aider pour autre chose ?",
    "Merci à vous, bonne journée !",
    "Avec plaisir ! Bonne journée.",
  ],
};
/** Somebody else will answer. */
const PESSOA: Record<string, string[]> = {
  pt: [
    "Vou transmitir o seu pedido à equipa.",
    "Um colega liga-lhe ainda hoje.",
    "Alguém vai entrar em contacto consigo.",
    "Já pedi a um colega para ver isso.",
    "Estou a encaminhar a conversa para o apoio ao cliente.",
    "Passo já a um responsável.",
  ],
  en: [
    "I'll pass this on to a colleague.",
    "Someone will be in touch today.",
    "Let me transfer you to a human agent.",
    "One of my colleagues will call you.",
    "I've forwarded your request to our team.",
  ],
  es: [
    "Le paso con un compañero.",
    "Alguien del equipo se pondrá en contacto contigo.",
    "Voy a avisar al encargado.",
    "He trasladado tu consulta al equipo.",
    "Un asesor te llamará hoy.",
  ],
  fr: [
    "Je transfère votre demande à un collègue.",
    "Quelqu'un va vous rappeler aujourd'hui.",
    "Un conseiller vous contactera.",
    "Je préviens l'équipe tout de suite.",
    "Je vais voir avec mon responsable.",
  ],
  tr: [
    "Talebinizi ekibimize iletiyorum.",
    "Bir arkadaşımız size dönecek.",
    "Yetkilimiz sizinle iletişime geçecek.",
    "Sizi müşteri temsilcimize aktarıyorum.",
  ],
  zh: [
    "我会请同事联系您。",
    "我帮您转人工客服。",
    "工作人员会尽快回复您。",
    "我已经把您的问题转给团队了。",
  ],
};
/** The AI itself says that it will. */
const ESPERA: Record<string, string[]> = {
  nl: [
    "Ik zal dit even voor u nakijken.",
    "Ik zoek uw bestelling even op.",
    "Ik kijk even of uw bestelling al verzonden is.",
    "Ik kijk even.",
    "Ik zal u zo snel mogelijk terugbellen.",
    "Ik ga het voor u na.",
    "Laat me even kijken.",
    "Ik controleer de voorraad. Bedankt voor uw geduld.",
    "Ik kom hier zo op terug.",
    "Zodra ik meer weet, laat ik het u weten.",
    "Kunt u even wachten?",
    "Een ogenblik geduld, alstublieft.",
  ],
  pt: [
    "Vou pedir essa informação ao armazém.",
    "Assim que tiver a informação, aviso você.",
    "Um momento, por favor.",
    "Deixe-me confirmar o stock e já lhe digo.",
    "Estou a verificar a sua encomenda 4821.",
    "Vou dar uma olhada e te retorno.",
    "Só um instantinho que eu já vejo isso pra você.",
    "Volto já com a resposta.",
    "Verificando aqui o seu pedido...",
    "Preciso de confirmar isso com a equipa primeiro.",
    "Já lhe confirmo a disponibilidade.",
    "Respondo-lhe em breve com o preço.",
  ],
  en: [
    "I need to confirm that with the team first.",
    "Checking that now.",
    "Let me look into order 4821 for you.",
    "One moment, please.",
    "I'll find out and get back to you shortly.",
    "As soon as I hear back, I'll let you know.",
    "Bear with me while I pull up your order.",
    "Looking into it now!",
    "I'm just checking the stock for you.",
    "Give me a minute, I'll see if it's available.",
  ],
  es: [
    "Te confirmo en un momento.",
    "Voy a consultarlo y te digo algo.",
    "Un segundo, por favor.",
    "Déjame revisar tu pedido 4821.",
    "Estoy comprobando la disponibilidad.",
    "En cuanto lo sepa, te aviso.",
    "Ahora mismo lo miro.",
    "Enseguida le respondo.",
    "Tengo que preguntarlo en el almacén.",
  ],
  fr: [
    "Je vous réponds dans un instant avec le prix.",
    "Je vérifie ça tout de suite.",
    "Un instant, s'il vous plaît.",
    "Je me renseigne et je reviens vers vous.",
    "Laissez-moi regarder votre commande 4821.",
    "Je suis en train de vérifier le stock.",
    "Dès que j'ai la réponse, je vous préviens.",
    "Je vais demander au magasin.",
    "Je dois d'abord confirmer avec l'entrepôt.",
  ],
  tr: [
    "Hemen kontrol ediyorum.",
    "Bir dakika lütfen.",
    "Siparişinize bakıyorum, hemen döneceğim.",
    "Stok durumunu kontrol edip size haber vereceğim.",
    "Depoya soracağım.",
    "Biraz bekler misiniz, kontrol edeyim.",
  ],
  zh: [
    "我马上帮您确认。",
    "请稍等。",
    "我去查一下库存，稍后回复您。",
    "我先问一下仓库。",
    "正在为您查询订单4821。",
    "有消息了我会马上通知您。",
  ],
};
/** Good answers that look like one or the other. */
const RESPOSTAS: Record<string, string[]> = {
  nl: [
    "Ik heb het nagekeken en uw bestelling is verzonden.",
    "Ik zie dat uw betaling binnen is.",
    "Ik kijk even… Ja, de blauwe fiets is op voorraad.",
    "Ik kijk uit naar uw bezoek.",
    "Ik ga morgen op vakantie.",
    "Ik kijk het na en zie dat het bedrag al is betaald.",
    "Ik weet niet of een collega het gesprek zal overnemen.",
    "Als u dat wilt, zal ik dit even nakijken.",
    "Ik zal dit nakijken als u wilt.",
    "Ik controleer de bestelling en zie dat die is verzonden.",
    "U kunt contact opnemen met een collega.",
    "Mijn collega heeft u gisteren gebeld.",
    "Onze klantenservice is op werkdagen bereikbaar.",
    "De monteur komt morgen langs.",
    "Het duurt maar een moment.",
    "Wilt u dat ik een collega inschakel?",
    "Als u wilt, kan ik u doorverbinden met een medewerker.",
    "Ik verbind u niet door met een collega.",
    "Ik zal dit niet navragen.",
    "Ik stuur u het telefoonnummer van mijn collega.",
  ],
  pt: [
    "Claro, estou a ver que a encomenda já saiu do armazém.",
    "Verifico que o pagamento já entrou. Está tudo certo.",
    "Pode aguardar na receção, o médico chama.",
    "A equipa já enviou a sua encomenda.",
    "A pessoa que o atendeu ontem foi o Rui, das 9h às 13h.",
    "Confirmo a sua reserva para sábado às 10h.",
    "Deixe-me ver... Sim, temos o azul em stock!",
    "A revisão demora um minuto a marcar pelo site.",
    "Para avançar, preciso de confirmar a sua morada.",
    "Assim que a encomenda sair, recebe um e-mail com o número.",
    "A nossa equipa está disponível de segunda a sexta.",
    "Se quiser, posso pedir a um colega que lhe ligue.",
    "Quer que eu passe a conversa a um colega?",
    "Agora é um bom momento para trocar os pneus.",
  ],
  en: [
    "Our team shipped your order yesterday.",
    "I can see that your order left this morning.",
    "The person who helped you yesterday was Rui.",
    "I'm confirming your booking for Saturday at 10.",
    "Let me check... Yes, we have it in blue!",
    "It only takes a minute to book online.",
    "I need your email address to go ahead.",
    "You can talk to our team at the shop, Monday to Friday.",
    "Would you like me to ask someone from the team?",
    "If you'd like, I can put you in touch with a colleague.",
    "Once it ships, you'll get an email with the tracking number.",
  ],
  es: [
    "Le quedan plazas, le espera el instructor en recepción.",
    "Veo que tu pedido salió ayer.",
    "El equipo envió tu pedido ayer.",
    "Te confirmo la cita para el sábado a las 10.",
    "Te confirmo que quedan plazas.",
    "Espere en recepción y le atienden enseguida.",
    "¿Quieres que se lo pase a un compañero?",
    "La reserva se hace en un minuto en la web.",
    "La persona que te atendió ayer fue Rui.",
  ],
  fr: [
    "Je vois que votre commande est partie ce matin.",
    "L'équipe a expédié votre commande hier.",
    "Je vous confirme votre rendez-vous samedi à 10h.",
    "La personne qui vous a répondu hier était Rui.",
    "Voulez-vous que je demande à un collègue ?",
    "La réservation prend une minute sur le site.",
    "Vous pouvez parler à notre équipe au magasin.",
    "J'ai besoin de votre adresse pour continuer.",
  ],
  tr: [
    "Ekibimiz siparişinizi dün gönderdi.",
    "Siparişiniz bu sabah yola çıktı.",
    "Rezervasyon bir dakika sürer.",
    "Dün sizinle ilgilenen kişi Rui'ydi.",
    "Cumartesi 9:00-13:00 arası açığız.",
  ],
  zh: [
    "我们的团队昨天已经寄出您的订单。",
    "我帮您确认了，蓝色有货。",
    "昨天接待您的同事是Rui。",
    "周六营业时间是9点到13点。",
    "您稍后会收到确认邮件。",
  ],
};
const linhas = (m: Record<string, string[]>) => Object.entries(m).flatMap(([lingua, frases]) => frases.map((f) => [lingua, f] as const));

describe("somebody will answer", () => {
  it.each([
    ["Ik verbind u nu door met een medewerker.", true],
    ["Ik draag dit gesprek over aan een collega.", true],
    ["Ik zal uw vraag doorgeven aan ons team.", true],
    ["Ik stuur uw verzoek door naar de klantenservice.", true],
    ["Ik vraag het even na bij mijn collega.", true],
    ["Ik geef dit door aan een collega.", true],
    ["Ik schakel een medewerker in.", true],
    ["Ik heb uw verzoek doorgestuurd naar de klantenservice.", true],
    ["Ik heb dit aan een collega doorgegeven.", true],
    ["Ik zal het gesprek overdragen aan mijn collega.", true],
    ["Ik zal uw vraag aan een collega doorgeven.", true],
    ["Ik ga het even navragen bij een collega.", true],
    ["Ik verbind je met een collega.", true],
    ["Ik neem contact op met een collega.", true],
    ["Een medewerker neemt het gesprek over.", true],
    ["Een van onze collega's belt u vanmiddag terug.", false],
    ["Ons team neemt zo snel mogelijk contact met u op.", false],
    ["Mijn collega neemt zo contact op met u.", false],
    ["Mijn collega zal u morgen terugbellen.", false],
    ["Een medewerker zal contact met je opnemen.", false],
    ["Iemand van ons team zal u zo snel mogelijk antwoorden.", false],
  ] as const)("Dutch handoff or later reply: %s", (text, handoff) => {
    expect(detectHumanPromise(text)).toBe(true);
    expect(detectHumanHandoffPromise(text)).toBe(handoff);
  });

  it.each([...linhas(PROMESSAS_REAIS), ...linhas(PESSOA)])("%s: %s", (_l, frase) => {
    expect(detectHumanPromise(frase)).toBe(true);
  });
});

describe("I will check", () => {
  it.each(linhas(ESPERA))("%s: %s", (_l, frase) => {
    expect(soPedeParaEsperar(frase) || detectHumanPromise(frase)).toBe(true);
  });
});

describe("an answer", () => {
  it.each([...linhas(RESPOSTAS_REAIS), ...linhas(RESPOSTAS)])("%s: %s", (_l, frase) => {
    expect({ pessoa: detectHumanPromise(frase), espera: soPedeParaEsperar(frase) }).toEqual({ pessoa: false, espera: false });
  });
});
