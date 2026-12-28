import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";

/**
 * What the customer reads when the reply will be late and NOBODY was called: the conversation stays
 * with the AI, which answers when it can. It therefore promises neither a person nor a time, unlike
 * the handover notice (`aviso-ao-lead.ts`).
 */
const TEXTOS: Record<string, string> = {
  pt: "Recebemos sua mensagem e ela ficou registrada. Nossa resposta vai demorar um pouco mais que o normal.",
  "pt-pt": "Recebemos a sua mensagem e ficou registada. A nossa resposta vai demorar um pouco mais do que o habitual.",
  es: "Recibimos tu mensaje y quedó registrado. Nuestra respuesta va a tardar un poco más de lo normal.",
  en: "We got your message and it's on record. Our reply will take a little longer than usual.",
  fr: "Nous avons bien reçu votre message. Notre réponse prendra un peu plus de temps que d'habitude.",
  nl: "We hebben uw bericht ontvangen. Onze reactie duurt iets langer dan gebruikelijk.",
  tr: "Mesajınızı aldık ve kaydettik. Yanıtımız her zamankinden biraz daha uzun sürecek.",
  zh: "您的消息我们已经收到并登记，这次回复会比平时稍慢一些。",
};

export function textoDaEspera(idioma: string | null | undefined): string {
  const procurar = (bruto: string) => {
    const codigo = bruto.trim().toLowerCase();
    return TEXTOS[codigo] ?? TEXTOS[codigo.split("-")[0]!];
  };
  return procurar(idioma ?? "") ?? procurar(IDIOMA_PADRAO) ?? TEXTOS.en!;
}
