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

  // ── Requests without an object or a "more", one per served language ──
  /\bnao\s+me\s+(?:contactem|contatem|contacte|contate|liguem|escrevam|chateiem|perturbem)\b(?=\s*(?:[.!,;]|$)|\s+(?:mais|nunca|novamente|outra\s+vez|por\s+favor)\b|\s+(?:por|pelo|no|antes|depois|a\s+noite|hoje|amanha)\b)/u,
  /\bnao\s+me\s+(?:mandem|enviem)\s+(?:mais\s+)?(?:mensagens|sms|publicidade|nada|promocoes|e-?mails)\b/u,
  new RegExp(
    `\\b(?:deixem|deixe|parem|pare)\\s+de\\s+(?:me\\s+|nos\\s+)?(?:enviar|mandar|contactar|contatar|ligar|escrever|chatear|incomodar)(?:-me)?\\b(?=\\s*(?:[.!,;?]|$)|\\s+(?:mais\\s+)?(?:mensagens|sms|publicidade|promocoes|e-?mails|coisas|isto|isso|para\\s+(?:mim|o\\s+meu))\\b)`,
    "u",
  ),
  /\bnao\s+(?:pretendo|quero|desejo)\s+(?:mais\s+)?(?:receber\s+(?:mais\s+)?)?(?:(?:as|os|vossas|suas)\s+)?(?:mensagens|publicidade|promocoes|sms|comunicacoes)\b/u,
  /\bnao\s+pretendo\s+(?:mais\s+)?(?:ser\s+contactad[oa]|receber\s+mais)\b/u,
  /\b(?:removam|remova|retirem|retire|tirem|tire|apaguem|apague|excluam|exclua|eliminem|elimine)\s+(?:o\s+)?(?:meu\s+)?(?:numero|contacto|contato|nome|telefone|telemovel)\s+d[ao]s?\s+(?:(?:vossas?|suas?)\s+)?(?:listas?|base|contactos|contatos)\b/u,
  /(?<!\bnao\s)\bdeixem-me\s+em\s+paz\b/u,
  /^\W*(?:please|pls|plz)\W+stop(?:\W+it)?\W*$|^\W*stop\W+(?:please|pls|it|now)\W*$/u,
  /\bi(?:\s+(?:want|wish|need|would\s+like)|\s*['’]d\s+like)\s+to\s+unsubscribe\b/u,
  /\b(?:(?:do\s+not|don['’]?t)\s+send|stop\s+sending)\s+(?:me|us)\s+(?:(?:any|more|these|those|your)\s+)*(?:messages?|texts?|sms|e-?mails?|promotions?|promos|offers|ads|marketing|anything|stuff)\b/u,
  /\babonelikten\s+c[ıi]kmak\s+istiyorum/u,
  /^[\s\p{P}]*(?:请|請)?(?:停止|别再发了?|別再發了?|不要再发了?|不要再發了?|别发了|別發了|不要发了|不要發了)[\s\p{P}]*$/u,
  /\bnao\s+(?:me\s+)?(?:mandem|enviem|mande|envie)\s+mais\s+(?:mensage(?:m|ns)|sms|publicidade|nada|promocoes|e-?mails?)\b/u,
  /(?:请勿|請勿)再?(?:发|發)了?[\s\p{P}]*$/u,
  new RegExp(`(?:不要|别|別|请勿|請勿)再?(?:发|發)[给給]我(?:任何)?${ZH_MESSAGES}`, "u"),
  /^\W*(?:arretez|stoppez)(?:\W+(?:svp|s['’]il\s+vous\s+plait))?\W*$/u,
  /\bje\s+ne\s+(?:veux|souhaite|desire)\s+plus\s+(?:de\s+|recevoir\s+(?:de\s+|vos\s+)?)?(?:vos\s+)?(?:messages?|sms|e-?mails?|publicites?|pubs?)\b/u,

  // ── Turkish ──
  /(?:mesaj\s+(?:atmay[ıi]n(?:[ıi]z)?|gondermeyin(?:iz)?|yazmay[ıi]n(?:[ıi]z)?)|bana\s+(?:art[ıi]k\s+)?yazmay[ıi]n(?:[ıi]z)?)(?![a-zı])/u,
  /(?:beni|numaram[ıi])\s+(?:(?:mesaj|gonderim|iletisim)\s+)?list(?:en?(?:iz)?|esin)den\s+(?:c[ıi]kar(?:[ıi]n(?:[ıi]z)?)?|sil(?:in(?:iz)?)?)(?![a-zı])/u,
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

/**
 * A refusal that carries one of these is not "stop writing to me": it restricts the
 * request (who, when, where, which channel or list), negates it or asks about it.
 * Such a sentence never blocks; a person decides.
 */
export const QUALIFIERS: readonly RegExp[] = [
  // question
  /[?？]|[吗嗎]\s*[。.!！]*$|^\W*(?:why|porque|por\s+que|pourquoi|neden|niye)\b|为什么|為什麼/u,
  // the request itself is negated
  /\b(?:don['’]?t|do\s+not|never|nao|no|ne)\s+(?:(?:ever|you|u|quero\s+que|quiero\s+que)\s+)?(?:stop|parem?|pares|deixem?\s+de|dejen?\s+de|arretez\s+(?:pas\s+)?de|cessez)\b|(?:别|別|不要)停|(?:durdurmay|kesmey)[ıi]n/u,
  // about somebody else
  /\b(?:(?:meu|minha)\s+(?:marido|esposa|mulher|filh[oa]|mae|pai|irma|irmao|namorad[oa]|chefe|soci[oa]|colega|funcionari[oa]|vizinh[oa]|av[oó]|ti[oa]|companheir[oa])(?!\s*,|\s+nao\s+me\s+(?:contate|contacte|mande|ligue|liga)\b)|mi\s+(?:esposa|esposo|marido|mujer|hij[oa]|madre|padre|mama|papa|herman[oa]|novi[oa]|jefe|soci[oa]|pareja)|my\s+(?:wife|husband|son|daughter|kids?|mom|mum|dad|mother|father|boss|partner|colleague|brother|sister|girlfriend|boyfriend|friend|assistant)|(?:ma|mon)\s+(?:femme|mari|fils|fille|mere|pere|patron|collegue|copine|copain|frere|soeur|ami|amie|conjoint))\b/u,
  /(?:^|\s)(?:e[sş]im(?:e|i)?|kar[ıi]ma?|kocama?|annem(?:e|i)?|babam[ai]?|o[gğ]lum[au]?|k[ıi]z[ıi]m[ae]?|arkada[sş][ıi]m[ae]?)(?![a-zı])|我(?:的)?(?:太太|老婆|丈夫|老公|妻子|儿子|兒子|女儿|女兒|妈|媽|爸|父母|同事|朋友|老板|老闆)/u,
  // a time of day or a period
  /(?<!\b(?:nem|ni|nor)\s+)\b(?:antes|depois|despues|before|after|until|till|avant|apres)\b|\b(?:hoje|amanha|tonight|today|tomorrow|demain|aujourd['’]hui|hoy|manana|bugun)\b|yar[ıi]n(?![a-zı])|\ba\s+noite\b|\bde\s+(?:manha|madrugada)\b|\b(?:fim|fins)\s+de\s+semana\b|\bweekends?\b|\bat\s+night\b|\bce\s+soir\b|\bpor\s+la\s+noche\b|\bfin(?:es)?\s+de\s+semana\b|\bsaat\b|['’]?(?:dan|den|tan|ten)\s+(?:once|sonra)(?![a-zı])|晚上|今天|明天|之前|周末|週末|\b\d{1,2}\s*(?:h|am|pm)\b/u,
  // a place
  /\b(?:em\s+casa|no\s+trabalho|no\s+escritorio|na\s+loja|no\s+correio|at\s+(?:home|work|the\s+office)|au\s+(?:travail|bureau)|a\s+la\s+maison|en\s+(?:casa|el\s+trabajo|la\s+oficina))\b|(?:^|\s)(?:i[sş]te|evde)(?![a-zı])|在(?:家|公司|单位|單位)/u,
  // one concrete list
  /\b(?:list|database)\s+(?:for|of)\b|\blista\s+(?:para|del)\b|\bliste\s+(?:pour|d['’]|du)\b|\blista\s+de\s+(?!(?:contactos?|contatos?|transmissao|envios?|mensagens|mensajes|disparos?|divulgacao|promocoes|promociones|ofertas|whatsapp|zap|voces|vcs)\b)/u,
];

/** "From now on" is permanent, not a time restriction: removed before the qualifiers run. */
export const FROM_NOW_ON =
  /\b(?:a\s+partir\s+de|desde|apartir\s+de|partindo\s+de|de|from)\s+(?:hoje|agora|amanha|hoy|manana|ahora|now|today|tomorrow|maintenant|aujourd['’]hui|demain)(?:\s+(?:em\s+diante|on|en\s+adelante))?\b/gu;

/** Publicity "of yours" sent home is still publicity: the place does not restrict it. */
export const PUBLICITY = /\b(?:publicidade|propaganda|publicidad)\b/u;

/** Exit signals that name no message outright: stop automated sends, a person decides. */
export const EXIT_SIGNALS: readonly RegExp[] = [
  /\b(?:chega|basta)\s+de\s+(?:mensage(?:m|ns)|publicidade|sms|mensajes?|publicidad)\b|\bja\s+chega\b|\bnao\s+(?:insistam|insista)\b/u,
  /\bstop\s+it\b|\benough\s+(?:with\s+(?:the\s+)?)?(?:messages|texts|e-?mails)\b|\b(?:too\s+many|so\s+many)\s+(?:messages|texts|e-?mails)\b/u,
  /\b(?:ca\s+suffit|fichez[-\s]moi\s+la\s+paix)\b|\btrop\s+de\s+(?:messages|sms|mails)\b/u,
  /\bart[ıi]k\s+yeter\b|yeter\s+art[ıi]k/u,
  /(?:太多|够了|夠了)(?:消息|信息|短信)?/u,
  // a request that is limited or polite, with no "more": never enough to block on its own
  /\b(?:don['’]?t|do\s+not)\s+(?:contact|message|text|call|e-?mail)\s+(?:me|us|my)\b/u,
  /\bstop\s+(?:messaging|texting|contacting|calling|e-?mailing)\s+(?:me|us|my)\b/u,
  /\bno\s+me\s+(?:llamen|llame|escriban|escriba|manden|mande|contacten|contacte)\b(?=\s*(?:[.!,]|$)|\s+(?:antes|depois|hoje|a\s+noite|despues|hoy|por|no|en)\b)/u,
  /\bnao\s+me\s+(?:liguem|contactem|contatem|mandem|enviem|escrevam)\b(?=\s*(?:[.!,]|$)|\s+(?:antes|depois|hoje|a\s+noite|despues|hoy|por|no|en)\b)/u,
  /(?<![a-z])deixa-me\s+em\s+paz/u,
  /\barreter\s+de\s+(?:me\s+(?:contacter|ecrire|envoyer|appeler)|m['’]\s*(?:envoyer|ecrire|appeler|contacter))\b/u,
  /(?:不要|别|別)[^，,。]{0,8}(?:联系|聯繫|打扰|打擾)我/u,
];

/**
 * Asking for another channel ("call me instead", "only here") restricts every sentence of
 * the message, not just the one that says it.
 */
export const CHANNEL_REDIRECT: readonly RegExp[] = [
  /\b(?:por|pelo|via)\s+(?:e-?mail|telefone|telemovel|sms|correio|correo|chamada|llamada|telefono)\b|\b(?:so|apenas|somente|solo|solamente)\s+(?:(?:por|pelo|no|en)\s+)?(?:aqui|whatsapp|e-?mail|mensagem|mensaje|correo)\b|\b(?:by|via)\s+(?:e-?mail|phone|sms|text|post|mail)\b|\b(?:only|just)\s+(?:here|on|by|via|whatsapp|text|e-?mail|call)\b|\b(?:whatsapp|e-?mail|text)\s+(?:only|is\s+(?:fine|enough|better))\b|\binstead\b|\bpar\s+(?:e-?mail|sms|telephone|courrier|mail)\b|\b(?:envoyez|ecrivez)(?:[-\s]+moi)?\s+(?:plutot\s+)?(?:un|des|par|sur)\b|\b(?:uniquement|seulement|plutot)\b|yeterli|yeter\s*$|\bsadece\b|[uü]zerinden|(?:只|仅|僅)(?:用|在|发|發)|(?:发|發)(?:短信|微信|消息|信息|邮件)(?:就|即)?(?:好|行|可以)/u,
  /(?<!\b(?:nao|no)\s+(?:me\s+)?)\b(?:mandem|mande|enviem|envie|envien)(?:[-\s](?:me|nos))?\s+(?:um\s+|uma\s+|un\s+)?(?:mensagem|e-?mail|whatsapp|sms|mensaje|correo)\b/u,
  /(?:^|[，,。])\s*(?:请|請)?(?:打电话|打電話|发邮件|發郵件)/u,
];
