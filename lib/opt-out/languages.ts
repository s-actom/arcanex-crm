/**
 * Opt-out phrases for the served languages `deteccao.ts` did not cover: European
 * Portuguese gaps, English, Turkish, Chinese and French. Same rule as there: a
 * cessation verb plus the communication itself, never a loose word.
 *
 * Every pattern runs on `normalizarTexto` output: lowercase, diacritics removed.
 * Turkish dotless `ı` survives that, hence `[ıi]`.
 */

/** Things that can be stopped without leaving: a parcel, an invoice, a quote. */
const PT_GOODS = "pedido|pedidos|encomenda|encomendas|entrega|entregas|fatura|faturas|boleto|boletos|cobranca|produtos?";
const FR_GOODS = "colis|commandes?|factures?|devis|produits?";
const EN_MESSAGES =
  "messages?|texts?|sms|e-?mails?|promotions?|promos|offers|ads|marketing|notifications?|newsletters?";
const ZH_MESSAGES = "(?:消息|信息|訊息|短信|簡訊|简讯|广告|廣告)";

export const UNEQUIVOCAL_PHRASES: readonly RegExp[] = [
  // ── Portuguese (Portugal) ──
  new RegExp(
    `\\b(?:par|deix)(?:a|e|em|ar)\\s+de\\s+me\\s+(?:enviar|mandar|contactar|contatar|ligar|escrever|chatear)\\b` +
      `(?!\\s+(?:(?:o|a|os|as|meu|minha)\\s+)?(?:${PT_GOODS})\\b)`,
    "u",
  ),
  /\b(?:quero|desejo|gostaria\s+de|pretendo)\s+deixar\s+de\s+receber\b(?=\s*(?:[.!]|$)|\s+(?:(?:mais|as|os|vossas|vossos|suas|seus)\s+)*(?:mensagens|sms|e-?mails|notificacoes|promocoes|ofertas|publicidade|campanhas|comunicacoes|newsletters?)\b)/u,
  /\bnao\s+me\s+(?:volte|voltem|voltes)\s+a\s+(?:contactar|contatar|ligar|escrever|enviar|mandar|chatear)\b/u,
  /\bnao\s+(?:volte|voltem)\s+a\s+(?:contactar|contatar|ligar|escrever|enviar|mandar)-me\b/u,
  /\bnao\s+quero\s+(?:mais\s+)?(?:ser\s+contactad[oa]|que\s+me\s+(?:contactem|contatem))\b/u,
  /\bnao\s+autorizo\s+(?:mais\s+)?(?:(?:o|a|os|qualquer)\s+)?(?:vosso\s+)?(?:contacto|contato|contactos|contatos|envio\s+de\s+(?:mensagens|sms|publicidade))\b(?!\s+(?:do|da|com)\b)/u,
  /\bnao\s+autorizo\s+que\s+me\s+(?:contactem|contatem)\b/u,
  // Only as the whole message: with a tail it is usually about the product plan.
  /^\W*(?:por\s+favor\W+)?cancelem\s+(?:a\s+)?minha\s+subscricao(?:\W+por\s+favor)?\W*$/u,

  // ── English ──
  /(?<!\b(?:not|never|don['’]?t)\s)\bstop\s+(?:messaging|texting|contacting|emailing|writing\s+to)\s+(?:me|us)\b/u,
  new RegExp(
    `(?<!\\b(?:not|never|don['’]?t)\\s)\\bstop\\s+sending\\s+(?:(?:me|us)\\s+)?(?:(?:any|more|these|those|your|the)\\s+)*(?:${EN_MESSAGES})\\b`,
    "u",
  ),
  /\b(?:remove|take|delete)\s+(?:me|my\s+(?:number|e-?mail|contact))\s+(?:from|off)\s+(?:(?:your|this|the)\s+)?(?:(?:mailing|contact|distribution|broadcast|marketing|sms)\s+)?(?:list|database)\b(?!\s+of\b)/u,
  new RegExp(
    `\\b(?:(?:do\\s+not|don['’]?t)\\s+(?:want|wish)|no\\s+longer\\s+(?:want|wish))\\s+to\\s+(?:receive|get)\\s+(?:(?:any|more|these|your|further)\\s+)*(?:${EN_MESSAGES})\\b`,
    "u",
  ),
  /\b(?:do\s+not|don['’]?t)\s+(?:contact|message|text|e-?mail|write\s+to)\s+(?:me|us)(?:\s+(?:again|any\s?more|ever\s+again)\b|\s*(?:[.!]|$))/u,
  /\b(?:please\s+|(?:want|like|wish)\s+to\s+)opt[\s-]?out\b(?!\s+of\s+(?!(?:(?:your|these|the)\s+)?(?:messages|texts|e-?mails|sms|marketing|list)\b))/u,
  /\bunsubscribe\s+me\b|\bplease\s+unsubscribe\b/u,

  // ── Turkish ──
  /(?:mesaj\s+(?:atmay[ıi]n(?:[ıi]z)?|gondermeyin(?:iz)?|yazmay[ıi]n(?:[ıi]z)?)|bana\s+(?:art[ıi]k\s+)?yazmay[ıi]n(?:[ıi]z)?)(?![a-zı])/u,
  /(?:beni|numaram[ıi])\s+(?:(?:mesaj|gonderim|iletisim)\s+)?listen?(?:iz)?den\s+(?:c[ıi]kar(?:[ıi]n(?:[ıi]z)?)?|sil(?:in(?:iz)?)?)(?![a-zı])/u,
  /(?:mesaj|sms|bildirim|e-?posta)(?:lar[ıi](?:n[ıi]z[ıi])?|ler)?\s+almak\s+istemiyorum/u,

  // ── Chinese ──
  new RegExp(`(?:不要|别|別|请勿|請勿)(?:再(?:给我|給我)?|给我|給我)(?:发|發|传|傳)送?(?:任何)?${ZH_MESSAGES}`, "u"),
  new RegExp(`停止(?:给我|給我|向我)?(?:发|發)送?${ZH_MESSAGES}`, "u"),
  new RegExp(`不(?:想|要)再?(?:收到|接收)(?:任何)?(?:你们的|你們的|您的)?${ZH_MESSAGES}`, "u"),
  /(?:不要|别|別|请勿|請勿)再(?:联系|聯繫|聯絡|联络|打扰|打擾|骚扰|騷擾)我/u,
  /把我从[^,，。]{0,12}(?:名单|列表)[中里]?(?:删除|移除)/u,
  /^[\s\p{P}]*(?:退订|退訂|取消订阅|取消訂閱)[\s\p{P}]*$/u,

  // ── French ──
  new RegExp(
    `\\b(?:arretez|arrete|cessez|cesse)\\s+de\\s+(?:m['’]\\s*(?:envoyer|ecrire|contacter)|me\\s+(?:contacter|relancer|solliciter|ecrire|envoyer))\\b` +
      `(?!\\s+(?:(?:le|la|les|mon|ma|mes)\\s+)?(?:${FR_GOODS})\\b)`,
    "u",
  ),
  new RegExp(
    `\\bne\\s+(?:me\\s+|m['’]\\s*)(?:envoyez|ecrivez|contactez|appelez)\\s+plus\\b` +
      `(?!\\s+(?:(?:de\\s+|d['’]\\s*)?(?:${FR_GOODS})|tard)\\b)`,
    "u",
  ),
  /\b(?:retirez|supprimez|enlevez)[-\s]+moi\s+de\s+(?:votre|vos|la|cette)\s+(?:listes?|base)\b(?!\s+d['’]\s*attente)/u,
  /\b(?:desinscrivez|desabonnez)[-\s]+moi\b(?!\s+(?:du|de\s+la|de\s+l['’])\s*(?!(?:liste|newsletter)))/u,
  /\bje\s+(?:veux|souhaite|voudrais)\s+(?:me\s+desabonner|me\s+desinscrire)(?=\s*(?:[.!]|$)|\s+de\s+(?:vos|votre|la)\s+(?:messages|sms|e-?mails|liste|newsletter)\b)/u,
  /\bje\s+ne\s+(?:veux|souhaite|desire)\s+plus\s+(?:recevoir\s+(?:(?:de|vos)\s+)?(?:messages?|sms|e-?mails?|publicites?|offres|promotions?)|etre\s+contactee?)\b/u,
];

/** Suggest the person wants out without saying so: stop replying, a human decides. */
export const AMBIGUOUS_PHRASES: readonly RegExp[] = [
  /\bcancele[m]?\s+(?:a\s+)?(?:minha\s+)?(?:subscricao|assinatura|inscricao)\b/u,
  /\bleave\s+me\s+alone\b/u,
  /\blaissez[-\s]moi\s+tranquille\b/u,
  /beni\s+rahat\s+b[ıi]rak/u,
  /(?:别|別|不要)(?:烦|煩)我/u,
];
