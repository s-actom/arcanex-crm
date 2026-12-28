import { describe, expect, it } from "vitest";

import { ehOptOutProvavel, ehPedidoDeOptOut } from "@/lib/opt-out/deteccao";

/**
 * Three outcomes. BLOCK: the whole message is the request, courtesy and a polite question aside.
 * DOUBT: an exit signal inside a question, a negation, about somebody else, or limited to a
 * channel, time, place or list: a person decides. NONE: an ordinary message.
 */
const CASES: Record<string, { block: string[]; doubt: string[]; none: string[] }> = {
  "pt-BR": {
    block: [
      "PARAR", "Pare de me mandar mensagens", "Parem de me enviar mensagem", "Não quero mais receber",
      "Não quero receber mais mensagens", "Não quero mais mensagem", "Não me mande mais mensagem", "Não me contatem",
      "Me tira da lista", "Me remova da lista de contatos", "Quero sair da lista", "Me descadastra, por favor",
      "Parem de entrar em contato", "Não entrem mais em contato", "Quero cancelar a assinatura das mensagens",
      "Não me liga mais", "A partir de hoje não me mandem mais nada", "Pode parar de me mandar mensagem?",
    ],
    doubt: [
      "Me deixa em paz", "Quero cancelar a assinatura", "Já chega", "Chega de mensagem",
      "Não quero receber em casa publicidade de vocês",
      "Não me mande mais mensagem de noite, só depois das 9", "Não me mandem mais mensagens por e-mail",
      "Parem de me ligar no trabalho", "Não quero mais receber mensagens depois das 18h",
      "Não me mandem mais mensagens, só por aqui", "Não me contatem por telefone",
      "Não quero que parem de me mandar mensagens", "Parem de me mandar mensagem antes das 8",
      "Não me liguem, mandem um email por aqui", "Pare de me mandar mensagem da lista para minha esposa",
    ],
    none: [
      "Tem como parar a dor?", "Posso sair antes das 15h?", "Quero cancelar a consulta", "Não quero receber o boleto",
      "Não quero receber ligação, só whatsapp", "Pode me mandar o orçamento?", "Parem de mandar o pedido nesse endereço",
      "Meu filho não me liga mais", "Obrigado pela mensagem", "Vou parar de tomar o remédio", "Qual o horário de vocês?",
      "Quero entrar na lista de espera", "Me tira uma dúvida", "Preciso sair mais cedo", "O carro não liga mais",
      "Pode mandar de novo?",
    ],
  },
  "pt-PT": {
    block: [
      "Não me contactem", "Não me contactem mais", "Deixem de enviar mensagens", "Deixem de me enviar mensagens",
      "Não pretendo receber mais mensagens", "Removam o meu número da vossa lista", "Podem deixar de me enviar mensagens?",
      "Não me enviem mais mensagens", "Retirem-me da vossa lista",
      "Não volte a contactar-me", "Não quero ser contactado", "Não autorizo o envio de mensagens",
      "Parem de me ligar", "Removam-me da lista de contactos", "Quero deixar de receber mensagens",
      "Apaguem o meu contacto da vossa base", "Não me liguem mais, obrigado",
    ],
    doubt: [
      "Não me contactem mais por email, só por aqui", "Não me contactem antes das 10h", "Cancelem a minha subscrição e a fatura",
      "Deixem de me enviar mensagens para o trabalho no escritório", 
      "Deixem-me em paz", "Não quero receber em casa publicidade vossa", "Não deixem de me enviar mensagens", "Não me liguem, só mensagem",
      "Não enviem mais mensagens à minha mulher, não me contactem sobre o meu marido", "Não me contactem hoje",
      "Não me liguem no trabalho", "Removam o meu número da lista de espera de amanhã", "Deixa-me em paz",
      "Não me contactem por telefone", "Chega de publicidade", "Não insistam",
    ],
    none: [
      "Bom dia, queria marcar para sexta", "Podem contactar-me amanhã?", "Qual é o preço?", "Quero cancelar a encomenda",
      "Não quero receber a fatura em papel", "Obrigada, até logo", "Deixem de mandar a encomenda para essa morada",
      "Podem ligar-me?", "Não recebi o código", "Quero alterar o meu número", "Perdi o vosso contacto",
      "Enviem-me o orçamento", "Não consigo ir amanhã", "Vou deixar o carro aí", "Já recebi a mensagem",
      "Têm lista de espera?",
    ],
  },
  en: {
    block: [
      "STOP", "Please stop", "Stop please", "I want to unsubscribe", "Don't send me messages", "Stop messaging me",
      "Stop texting me", "Please stop contacting me", "Stop sending me promotions", "Remove me from your list",
      "Take my number off your list", "I don't want to receive any more messages", "Do not contact me again",
      "Don't text me anymore", "Please opt out", "Unsubscribe me", "I no longer wish to receive these emails",
      "From now on, do not message me", "Can you stop messaging me?",
    ],
    doubt: [
      "Why did you stop messaging me?", "please don't ever stop messaging me", "Don't text me again before 9am",
      "Remove me from the list for tomorrow's class", "Stop texting my wife",
      "Don't message me by email, only here", "Stop calling, text only. Don't contact me again", "Do not contact me at work",
      "Don't send me messages after 8pm", "Stop messaging me, email me instead", "Leave me alone",
      "Too many messages", "Enough with the messages", "Never stop sending me offers", "Don't text me today",
    ],
    none: [
      "Can the pain stop?", "I need to stop by tomorrow", "Please send me the price", "Can I cancel my appointment?",
      "Where is the bus stop near you?", "Thanks for the message", "I didn't get your text", "Call me tomorrow",
      "Don't forget to message me", "Please remove the onions from my order", "Is the offer still on?",
      "I want to subscribe", "My son stopped eating", "Stop by any time", "Send me an email",
      "I will not be able to come",
    ],
  },
  es: {
    block: [
      "BAJA", "No me escriban más", "No quiero recibir más mensajes", "Deja de escribirme", "Dejen de mandarme mensajes",
      "No quiero más publicidad", "Dame de baja", "No quiero que me contacten", "Sácame de la lista",
      "No me llamen más", "Quiero darme de baja", "Bórrame de tus contactos", "No me manden más mensajes",
      "Paren de enviarme mensajes", "No quiero recibir publicidad", "Salir de la lista", "Me desuscribo, desuscribirme",
      "¿Puedes dejar de escribirme?",
    ],
    doubt: [
      "Déjame en paz", "Quiero cancelar la suscripción", "¿Cómo salgo de la lista?", "No me llamen antes de las 9",
      "No me escriban más por correo, solo por aquí", "Deja de escribirme a mi trabajo en la oficina",
      "No le escriban más a mi esposa, no me contacten más por ella, mi esposa", "Ya basta", "Basta de mensajes",
      "No me manden más mensajes hoy", "No dejen de escribirme", 
      "No me llamen más, solo mensaje", "Sácame de la lista de la clase de mañana", "Ya no me interesa",
      "No me molesten",
    ],
    none: [
      "¿Cómo parar el dolor?", "Voy a salir ahora", "No quiero recibir la factura, mándala por correo", "Quiero una cita",
      "Gracias por el mensaje", "¿Cuál es el precio?", "Quiero cancelar la cita", "Puedes llamarme mañana",
      "No me interesa ese plan, pero sí el otro", "Mándame el presupuesto", "¿Doy de baja la pauta?",
      "Mi hijo no me escribe", "Necesito bajar el precio", "Ya recibí todo", "Hasta luego", "Quiero entrar en la lista de espera",
    ],
  },
  tr: {
    block: [
      "STOP", "Abonelikten çıkmak istiyorum", "Mesaj atmayın", "Lütfen mesaj atmayın", "Bana mesaj atmayın",
      "Mesaj göndermeyin", "Bana yazmayın", "Artık bana yazmayın", "Beni listeden çıkarın", "Numaramı listeden silin",
      "Mesaj almak istemiyorum", "SMS almak istemiyorum artık, mesaj atmayın", "Lütfen bana mesaj göndermeyin",
      "Mesajları almak istemiyorum", "Bildirim almak istemiyorum", "Beni mesaj listesinden çıkarın",
      "Bana bir daha mesaj atmayınız", "E-posta almak istemiyorum",
    ],
    doubt: [
      "Eşime mesaj atmayın", "SMS almak istemiyorum, WhatsApp yeterli", "Neden mesaj göndermeyin dediniz?",
      "Mesaj atmayın, sadece arayın", "Saat 9'dan önce mesaj atmayın", "Yarın mesaj atmayın", "İşte bana yazmayın",
      "Anneme mesaj göndermeyin", "Beni rahat bırak", "Artık yeter", "Bugün mesaj göndermeyin",
      "Babama mesaj atmayın", "Evde mesaj almak istemiyorum", "Akşam 8'den sonra yazmayın, mesaj atmayın",
      "Oğluma mesaj atmayın", "Mesaj atmayın mı?",
    ],
    none: [
      "Merhaba", "Fiyat nedir?", "Randevu almak istiyorum", "Ağrı nasıl durur?", "Bana mesaj atın",
      "Mesajınızı aldım", "Teşekkür ederim", "Siparişimi iptal etmek istiyorum", "Yarın gelebilir miyim?",
      "Lütfen beni arayın", "Listeyi gönderir misiniz?", "Abone olmak istiyorum", "Faturayı almadım",
      "Adresiniz nerede?", "Durakta bekliyorum", "Kargom gelmedi",
    ],
  },
  zh: {
    block: [
      "停止", "别再发了", "請勿再發了", "不要再发了", "别给我发消息了", "不要再给我发短信", "请勿给我发广告", "停止发送信息",
      "停止给我发消息", "不想再收到你们的消息", "不要再联系我", "别再打扰我", "請勿再騷擾我", "把我从名单中删除", "退订",
      "取消订阅", "不要发给我广告", "別再聯絡我",
    ],
    doubt: [
      "请勿再联系我太太", "不要再给我发短信，打电话", "别给我发消息吗？", "明天不要给我发消息", "晚上别再联系我",
      "别再联系我老公", "不要再联系我的同事", "别烦我", "消息太多了", "够了", "不要停止给我发消息", "不要在公司再联系我",
      "别再联系我，发邮件就好", "今天别给我发消息", "只用微信，不要给我发短信", "为什么不要再联系我",
    ],
    none: [
      "你好", "多少钱", "我想预约", "怎么停止疼痛", "请给我发价格", "我收到消息了", "谢谢", "明天可以吗", "我要取消订单",
      "请联系我太太", "发给我地址", "停车场在哪里", "我想订阅", "别担心", "不要辣", "再发一次",
    ],
  },
  fr: {
    block: [
      "STOP", "Arrêtez", "Je ne veux plus de messages", "Arrêtez de m'envoyer des messages", "Cessez de me contacter",
      "Ne m'envoyez plus de SMS", "Ne me contactez plus", "Ne m'appelez plus", "Retirez-moi de votre liste",
      "Supprimez-moi de vos listes", "Désabonnez-moi", "Désinscrivez-moi", "Je veux me désabonner",
      "Je ne souhaite plus recevoir de messages", "Je ne veux plus recevoir vos offres", "Ne m'écrivez plus",
      "Arrêtez svp", "Je ne veux plus être contacté", "Pouvez-vous arrêter de me contacter ?",
    ],
    doubt: [
      "Ne m'appelez plus, envoyez un message", "Ne m'appelez plus au travail",
      "Ne me contactez plus avant 9h", "Ne m'envoyez plus de SMS, seulement par e-mail", "Laissez-moi tranquille",
      "Ça suffit", "Trop de messages", "Ne me contactez plus aujourd'hui", "Pourquoi arrêtez de me contacter",
      "Retirez-moi de la liste pour le cours de demain", "Ne me contactez plus, contactez ma femme",
      "Arrêtez de m'envoyer des messages le week-end, avant lundi", "Ne m'appelez plus, écrivez-moi par e-mail",
      "Ne me contactez plus ce soir", "Ne m'appelez plus à la maison",
    ],
    none: [
      "Bonjour", "Quel est le prix ?", "Je voudrais un rendez-vous", "Comment arrêter la douleur ?",
      "Envoyez-moi le devis", "Merci pour le message", "Je veux annuler ma commande", "Appelez-moi demain",
      "Où est l'arrêt de bus ?", "Je n'ai pas reçu le colis", "Arrêtez de m'envoyer les factures en double",
      "Je souhaite m'abonner", "Ne vous inquiétez pas", "Je ne viendrai pas", "Vous pouvez m'écrire",
      "Je suis sur la liste d'attente ?",
    ],
  },
};

const outcome = (text: string) =>
  ehPedidoDeOptOut(text) ? "block" : ehOptOutProvavel(text) ? "doubt" : "none";

describe.each(Object.entries(CASES))("opt-out in %s", (_language, cases) => {
  it.each(["block", "doubt", "none"] as const)("%s", (expected) => {
    expect(cases[expected].length).toBeGreaterThanOrEqual(15);
    expect(cases[expected].filter((t) => outcome(t) !== expected).map((t) => `${t} => ${outcome(t)}`)).toEqual([]);
  });
});
