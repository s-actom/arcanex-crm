import { describe, expect, it } from "vitest";

import { ehOptOutProvavel, ehPedidoDeOptOut } from "@/lib/opt-out/deteccao";

/** Refusals that must block, per served language. */
const BLOCK: Record<string, string[]> = {
  "pt-BR": ["PARAR", "Não quero mais receber mensagens", "Parem de me mandar mensagens", "Não me contatem mais"],
  "pt-PT": [
    "Não me contactem mais", "Deixem de me enviar mensagens", "Deixem de me contactar", "Não me voltem a contactar",
    "Cancelem a minha subscrição", "Removam-me da vossa lista", "Não autorizo o contacto", "Parem de me chatear",
    "Quero deixar de receber mensagens", "Retirem-me da lista", "Não me enviem mais mensagens", "Não quero ser contactado",
  ],
  en: [
    "STOP", "unsubscribe", "opt out", "Opt-out", "Please stop messaging me", "Stop sending me messages",
    "Remove me from your list", "Take me off this list", "I don't want to receive messages anymore",
    "I don’t want to receive messages anymore", "Do not contact me again",
  ],
  es: ["BAJA", "No quiero recibir más mensajes", "Dejen de escribirme", "Quiero darme de baja", "No me escriban más"],
  tr: ["Bana mesaj atmayın", "Beni listeden çıkarın", "Mesaj almak istemiyorum", "Lütfen mesaj göndermeyin"],
  zh: ["退订", "不要再给我发消息", "请勿再联系我", "别再给我发广告了", "停止发送短信", "我不想再收到你们的信息", "不要再給我發訊息"],
  fr: [
    "STOP", "Arrêtez de m'envoyer des messages", "Ne me contactez plus", "Ne m'envoyez plus de SMS",
    "Retirez-moi de votre liste", "Désinscrivez-moi", "Je veux me désabonner", "Je ne veux plus recevoir de messages",
  ],
};

/** Ordinary sentences: nobody gets blocked. */
const KEEP: Record<string, string[]> = {
  pt: [
    "Não me voltaram a contactar, ainda estou à espera do orçamento", "Cancelem a minha consulta de amanhã, por favor",
    "Deixem de me enviar a fatura em papel e mandem por email", "Não autorizo o débito antes de ver o orçamento",
    "Removam um artigo da minha lista de compras", "Podem parar a entrega de sexta? Quero recebê-la na segunda",
    "Não quero receber em casa, vou buscar à loja", "Tem como parar a dor?", "Quero deixar de receber a fatura em papel",
    "Posso cancelar a minha subscrição e voltar depois?", "O médico deixou de me ligar", "Removam-me da lista de espera",
    "Não autorizo o contacto com o meu marido",
  ],
  en: [
    "stop by at 3pm?", "Don't stop messaging me, I love the updates", "Can you stop sending the parcel to my old address?",
    "Remove me from the waiting list", "I don't want to receive the parcel at home", "Don't text me, call me instead",
    "Can I opt out of the insurance?", "How do I stop the pain?", "I want to cancel my appointment",
  ],
  tr: [
    "Mesaj atmayı unutmayın", "Randevumu iptal edin", "Beni bekleme listesinden çıkarın", "Yarın mesaj atarım",
    "Ağrıyı nasıl durdurabilirim?",
  ],
  zh: ["我明天发消息给你", "不要发错地址", "我想取消订阅的价格是多少?", "请再联系我", "帮我取消明天的预约"],
  fr: [
    "Arrêtez de m'envoyer les factures par courrier", "Ne m'appelez plus tard que 18h", "Retirez-moi de la liste d'attente",
    "Je veux plus d'informations", "Je veux annuler mon rendez-vous", "Comment arrêter la douleur ?",
  ],
};

describe("opt-out in every served language", () => {
  for (const [language, phrases] of Object.entries(BLOCK)) {
    it.each(phrases)(`${language} blocks: %s`, (phrase) => {
      expect(ehPedidoDeOptOut(phrase)).toBe(true);
    });
  }
  for (const [language, phrases] of Object.entries(KEEP)) {
    it.each(phrases)(`${language} does not block: %s`, (phrase) => {
      expect(ehPedidoDeOptOut(phrase)).toBe(false);
    });
  }
  it.each(["Cancele a minha subscrição, se faz favor", "Leave me alone", "Laissez-moi tranquille", "别烦我"])(
    "hands over to a person without blocking: %s",
    (phrase) => {
      expect(ehOptOutProvavel(phrase)).toBe(true);
    },
  );
});
