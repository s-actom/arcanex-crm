/**
 * Is the whole message a menu or an automatic notice?
 *
 * A bot on the other side writes "4 - Falar com um atendente" or "press 0 for an agent", and that
 * is not a request. A customer who complains about our menu quotes the same words, and is one.
 * What tells them apart is the rest of the message: what is left after taking away the numbered
 * options, the instructions and the offers. If somebody asks for a person there, in their own
 * voice, the message is a person's.
 */
import { asksForPerson, asksForPersonInOwnVoice } from "@/lib/ai/handoff/person-request";
import { normalizeForMatch } from "@/lib/ai/handoff/tagged-text";

const OPTION_START = String.raw`(?:\*{0,2}\d{1,2}\*{0,2} ?[-\u2013\u2014.)\]:\u3001]|\*\d{1,2}\*|\d\ufe0f?\u20e3)`;
const OPTION = new RegExp(String.raw`(?:^|\n| [/|\u2022] ?| (?=\d{1,2} ?[-.)\]] ))[^\S\n]*${OPTION_START}`, "gu");
const IS_OPTION = new RegExp(`^\\s*${OPTION_START}`, "u");

/** Keys and keywords somebody is told to send back. */
const PRESS = String.raw`(?:digite|tecle|prima|pressione|aperte|marque|marca|presione|presiona|pulse|pulsa|oprima|press|dial|tapez|appuyez sur|composez)`;
const SEND = String.raw`(?:responda|responde|escolha|escolhe|selecione|seleciona|envie|mande|escreva|escribe|escriba|elija|elige|seleccione|envia|reply|respond|type|text|choose|select|send|repondez|ecrivez|choisissez|envoyez|selectionnez)`;
const KEY = String.raw`(?:(?:with|com|con|avec|par) )?(?:(?:o|a|um|uma|el|la|una?|le|une?|the|an?) )?(?:numero|opcao|opcion|option|number|chiffre|palavra|palabra|word|mot|letra|letter|tecla|["\u201c'*]?\d{1,2}\b)`;
/** Words a bot offers as an answer. */
const KEYWORD = "(?:sim|nao|ok|menu|sair|ajuda|atendente|humano|pessoa|agente|asesor|humain|conseiller|yes|no|help|agent|human|stop|start|oui|non|si)";
const INSTRUCTION = new RegExp(
  [
    String.raw`\b${PRESS} (?:${KEY})`,
    String.raw`\b(?:${SEND}) ${KEY}`,
    String.raw`(?:^|[,.:;!?\n] ?)(?:${PRESS}|${SEND}) (?:["\u201c'*]{1,2}[a-z]+["\u201d'*]{1,2}|[a-z]+(?= (?:para|for|pour|to (?:speak|talk|chat|get|reach|be|continue|see|start|return|go))\b)|${KEYWORD}(?= ?(?:$|[.!\n,])))`,
    String.raw`\b\d{1,2}(?:'[a-z]{1,3})?,? (?:tuslay[iu]n|yaz[iu]n|bas[iu]n)|\bnumara(?:y[iu])? (?:tusla|yaz|sec)[a-z]*`,
    String.raw`(?:请|請)?(?:按|回复|回復|回覆|输入|輸入|发送|發送|选择|選擇|拨打|撥打) ?(?:数字|數字|["\u201c「]|\d)`,
  ].join("|"),
  "gu",
);
/** The word to type comes right after or right before: the rest of that sentence is a quotation. */
const QUOTED_AFTER = /\b(?:digite|escreva|escriba|escribe|envie|mande|type|text|reply|send|ecrivez|envoyez|tapez|yaz[iu]n)\b ?:?/u;
const QUOTED_BEFORE = /\b(?:yaz[iu]n(?:iz)?|yazabilirsiniz)\W*$/u;

/** Offers: "se quiser falar com...", "to talk to...", "如需人工". */
const OFFER = new RegExp(
  [
    String.raw`^\W*(?:para|pra|to|pour|if|se|si|caso|when|quando|should you) `,
    String.raw`\b(?:if you|se (?:quiser|desejar|preferir|precisar|pretender|voce)|si (?:desea|quiere|quieres|prefiere|necesita|vous|tu)|caso (?:queira|prefira|deseje|precise))\b`,
    String.raw`^\W*(?:gostaria|deseja|quer|prefere|would you|do you|voulez|souhaitez|desea|quiere|quieres|le gustaria)\b[^?]*\?`,
    String.raw`\b[a-z]+(?:sterseniz|yorsaniz|mek icin|mak icin)\b`,
    "如需|如果|若需|若要|需要[^\\n]{0,8}请|需要[^\\n]{0,8}請",
  ].join("|"),
  "u",
);

/** "You can speak to a person Monday to Friday": it tells the reader, who does not ask. */
const TELLS_WHEN_OPEN = new RegExp(
  [
    String.raw`\byou (?:can|may) [^?]{0,80}\b(?:mon|tues|wednes|thurs|fri|satur|sun)day (?:to|through|thru|until|till|and|-) `,
    String.raw`(?:^|,|\bvoce |\bvoces ) ?(?:pode|podem|podera|poderao) (?:falar|conversar) [^?]{0,80}\b(?:de|entre) (?:segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:-feira)? (?:a|e|ate) `,
    String.raw`(?:^|,|\busted |\bustedes ) ?(?:puedes?|pueden|podra|podras|podran) (?:hablar|conversar|chatear|comunicarse) [^?]{0,80}\b(?:de|entre) (?:lunes|martes|miercoles|jueves|viernes|sabado|domingo) (?:a|y|hasta) `,
    String.raw`\bvous (?:pouvez|pourrez) [^?]{0,80}\b(?:du|entre) (?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche) (?:au|et) `,
  ].join("|"),
  "u",
);
/** Not the days when somebody else can be reached: "pode falar com o meu marido de segunda a sexta". */
const tellsWhenOpen = (sentence: string) => TELLS_WHEN_OPEN.test(sentence) && asksForPerson(sentence);

/** "Deseja falar com um atendente? Responda SIM ou NÃO": without the offer, a customer may write it. */
const YES_OR_NO = new RegExp(String.raw`\b${SEND} (?:(?:with|com|con|avec|par) )?["*]?${KEYWORD}["*]? (?:ou|or|o|u) `, "u");
const ASKS_THE_READER =
  /^\W*(?:(?:gostaria de|deseja|quer|prefere|desea|quieres?|prefiere|le gustaria) |(?:voulez|souhaitez)-vous |(?:would you like|do you (?:want|wish|need)) to )/u;
const offersPerson = (sentence: string) => ASKS_THE_READER.test(sentence) && asksForPerson(sentence.replace(ASKS_THE_READER, ""));

const VIRTUAL = "(?:virtual|digital|automatic[oa]|automatizad[oa]|automated|automatic|virtuel(?:le)?|automatique)";
/** Only what nobody writes about themself: quoting the bot is what somebody who is fed up does. */
const DECLARES = new RegExp(
  [
    String.raw`(?<!\bnao )\bsou (?:(?:o|a|um|uma|seu|sua) )?(?:(?:assistente|atendente) ${VIRTUAL}|robo|bot|chatbot)\b`,
    String.raw`(?<!\bnao )\bsou (?:o|a) [a-z]+, (?:(?:o|a|um|uma|seu|sua) )?(?:assistente|atendente) ${VIRTUAL}\b`,
    String.raw`(?<!\bnot )(?<!\bno )\b(?:i am|i'm) (?:[a-z]+, )?(?:a|an|the|your) ${VIRTUAL} (?:assistant|agent)\b`,
    String.raw`(?<!\bno )\bsoy (?:[a-z]+, )?(?:(?:el|la|un|una|tu|su) )?(?:(?:asistente|agente) ${VIRTUAL}|robot|bot)\b`,
    String.raw`\bje suis (?:[a-z]+, )?(?:l'|un |une |votre )(?:assistante?|agent) ${VIRTUAL}\b`,
    String.raw`\bben (?:bir |[a-z]+, )?sanal asistan`,
    "我是(?:[^，,。\\n]{0,8}[，,])?(?:您的)?(?:智能|虚拟|虛擬|AI|ai)(?:助手|客服|助理)|您的智能助手",
    // "this is an automatic message", or the message opens with those words as a title
    String.raw`\b(?:est[ae] e uma|esta es una|este es un|isto e uma|this is an|ceci est (?:un|une)) (?:mensagem|resposta|mensaje|respuesta|message|reply|response|reponse) ${VIRTUAL}`,
    String.raw`\b(?:esta|this) (?:mensagem|resposta|mensaje|respuesta|message|reply) (?:e|es|is) ${VIRTUAL}`,
    String.raw`\bthis is an ${VIRTUAL} (?:message|reply|response)\b`,
    String.raw`(?:^|\n)\W*(?:mensagem|resposta|mensaje|respuesta|message|reponse) ${VIRTUAL} ?(?:$|[:.!\n-])`,
    String.raw`(?:^|\n)\W*${VIRTUAL} (?:message|reply|response) ?(?:$|[:.!\n-])`,
    String.raw`\bbu (?:otomatik bir|bir otomatik) (?:mesaj|yanit)`,
    "(?:这|這)是(?:一条|一條)?(?:系统|系統)?自动(?:回复|消息)|(?:^|\\n)\\W*(?:系统)?自动回复 ?[:：]",
  ].join("|"),
  "u",
);

export const declaresAutomation = (text: string) => DECLARES.test(normalizeForMatch(text));

const SENTENCE = /[\n.!;:\u3002\uff01\uff1b\uff1a]+|(?<=[?\uff1f])| [/|\u2022] /u;

/** The sentences that are neither an option, nor an instruction, nor an offer. */
function ownWords(normalized: string): string[] {
  const kept: string[] = [];
  let quoting = false;
  for (const sentence of normalized.replace(OPTION, "\n1) ").split(SENTENCE)) {
    if (sentence.trim() === "" || IS_OPTION.test(sentence)) continue;
    const isQuotation = quoting || QUOTED_BEFORE.test(sentence);
    quoting = /\b(?:digite|escreva|escriba|escribe|envie|type|reply|ecrivez|yaz[iu]n)\W*$/u.test(sentence);
    if (isQuotation || OFFER.test(sentence) || tellsWhenOpen(sentence)) continue;
    kept.push(sentence.replace(INSTRUCTION, " | ").split(QUOTED_AFTER)[0] ?? "");
  }
  return kept;
}

const COMPLAINS = /\b(?:nao|nunca|ninguem|not|never|nobody|no|nadie|pas|personne|yok|hic)\b|n't\b|[\u4e0d\u6ca1\u6c92]/u;

const numbersOf = (normalized: string) =>
  new Set([...normalized.matchAll(OPTION)].map((option) => option[0].replace(/\D/gu, "")));

/** True when the message is a menu or an automatic notice from beginning to end. */
export function isAutomaticMessage(text: string): boolean {
  const normalized = normalizeForMatch(text);
  INSTRUCTION.lastIndex = 0;
  const instructs = INSTRUCTION.test(normalized);
  const lists = numbersOf(normalized).size >= 2;
  const sentences = normalized.split(SENTENCE);
  const announces =
    DECLARES.test(normalized) || sentences.some(tellsWhenOpen) || (YES_OR_NO.test(normalized) && sentences.some(offersPerson));
  if (!instructs && !lists && !announces) return false;
  if (ownWords(normalized).some(asksForPersonInOwnVoice)) return false;
  if (instructs || announces) return true;
  // Numbered lines alone: customers number their own questions, so an option must be the request,
  // and customers number their complaints too: "1. não chegou / 2. quero falar com alguém".
  const options = normalized
    .replace(OPTION, "\n1) ")
    .split("\n")
    .filter((line) => IS_OPTION.test(line))
    .map((line) => line.replace(IS_OPTION, ""));
  if (options.some((option) => COMPLAINS.test(option)) && options.some(asksForPersonInOwnVoice)) return false;
  return options.some(asksForPerson);
}
