/**
 * The request for a person in Turkish.
 *
 * Turkish says it with endings: the person takes "with" (-la, -yle) or "to" (-a, -ye), and the
 * verb carries the will, the ability or the refusal ("görüşmek istiyorum", "görüşebilir miyim",
 * "bağlamayın"). So words are classified by stem and ending, and the rules read the classes, as
 * in `person-request.ts`. The text arrives without accents and without the dotless i.
 *
 * Classes: P person (bare)  O person as object  I with a person  D to a person  M somebody of mine
 *          G the person whose act is wanted: "birinin beni araması"
 *          F asked of a person: "birinden"
 *          v meeting, talking or settling  g getting connected or reaching  c the same, already asked for
 *          a pass me on  k call me  + want or need  - refuse  ? question  j is there
 *          m could (needs "miyim" after it)  1 "miyim", "miyiz"  q the other question words
 *          u will call me  h how, why, when  e "that I can talk to"  b with a machine  Z artificial  x anything else
 */
import { COMMA, QUESTION, STOP, SlipFinder, isBreak, type Word } from "@/lib/ai/handoff/tagged-text";

const PERSON_STEM = `insan|temsilci|yetkili|operator|yonetici|mudur|biri(?:si)?|kisi|danisman|uzman|calisan|gorevli|sorumlu|patron|sef|amir|supervizor|eleman|satici|personel|asistan|ekip|ekib|hizmet|destek|desteg|musteri temsilci|sahib|sahip|departman|birim|bolum|kimse`;
const PLURAL_AND_YOURS = "(?:ler|lar)?(?:iniz|unuz|niz|nuz|leri|lari|si|su|i|u)?";
const person = (ending: string) => new RegExp(`^(?:${PERSON_STEM})${PLURAL_AND_YOURS}${ending}$`, "u");
const MAY_BE_PERSON = new RegExp(`^(?:${PERSON_STEM})`, "u");
const WITH_PERSON = person("(?:yla|yle|la|le)");
const TO_PERSON = person("(?:n?[ae]|y[ae])");
const PERSON_OBJECT = person("(?:n?[iu]|y[iu])");
const PERSON = person("");
const PERSON_OWNER = person("n?[iu]n");
const FROM_PERSON = person("n?d[ae]n");
const WITH_MACHINE = /^(?:ro)?bot(?:lar)?(?:la|unuzla|inizla)$|^makineyle$|^zekayla$/u;
/** "müdürüm", "patronumla": the customer's own manager. */
const MY_PERSON = new RegExp(`^(?:${PERSON_STEM})(?:im|um|m|imiz|umuz|miz)(?:l[ae]|[aeiu])?$`, "u");

const TALK = "(?:gorus|konus|yazis|iletis|sohbet et|gorusme yap|irtibat kur|iletisim kur|iletisime gec|irtibata gec|temasa gec|temas kur|kur|gec|coz|hallet|tartis)";
const REACH = "(?:baglan|ulas|eris|aktaril|yonlendiril|bagla|aktar|yonlendir)";
const COULD = (stem: string) => new RegExp(`^${stem}y?[ae]bil(?:ir|irm[iu]y[iu][mz])$`, "u");
/** The verb in the dictionary form or as "that I ...", waiting for "istiyorum" or "lazım". */
const waiting = (stem: string) => new RegExp(`^${stem}(?:m[ae][mk]|m[ae]yi|m[ae]m[iu]z|m[ae]liyi[mz]?)$`, "u");
/** The verb that already asks, or complains of not managing. */
const asking = (stem: string) =>
  new RegExp(`^${stem}(?:y?[ae]y[iu]m|y?[ae]l[iu]m|m[ae]l[iu]y[iu][mz]|[iu]r[iu]m|y?[ae]m[iu]yor[a-z]{0,2}|y?[ae]bil(?:ir[iu]m|sem|irsem))$`, "u");
const TALK_WAITING = waiting(TALK);
const TALK_ASKING = asking(TALK);
const REACH_WAITING = waiting(REACH);
const REACH_ASKING = asking(REACH);
const TALK_COULD = COULD(TALK);
const REACH_COULD = COULD(REACH);
const PASS_ME_ON = /^(?:gorustur|baglan|bagla|aktar|yonlendir|gecir|cevir|devret)(?:y?[iu]n(?:iz)?|r|ir|y?[ae]bil(?:ir)?|sana|sen|s[ae]niz|verin|yiver)?$/u;
const CALL_ME = /^(?:ara|cagir)(?:s[iu]n|y[iu]n|[iu]n|r|[iu]r|yabilir|abilir|mas[iu](?:n[iu])?|sana)?$|^(?:ilgilen|don|ulas|yaz|baglan|gorus|konus)(?:s[iu]n|m[ae]s[iu](?:n[iu])?|[ae]bilir)$/u;
const WANT = /^(?:ist(?:iyorum|erim|iyoruz|eriz|iyom|iyrum|iyorm|erdim|emekteyim)|lazim|gerek|gerekiyor|gerekli|sart|mumkun|rica|talep|ihtiyacim|tercih|arzu)$/u;
const REFUSE = /^(?:istem(?:iyorum|em|iyoruz|iyom|edim|ez)|gerekm[ei]\w*|degil|yok|gereksiz|istemeden|olmasin)$/u;
const SMALL = /^(?:bir|bi|gercek|canli|hemen|simdi|lutfen|acil|acilen|artik|direkt|dogrudan|hakkinda|ile|musteri|satis|teknik|yetkili|uzman|sizden|sizin|biriyle|de|da|ben|beni|bana|bizi|bize|benim|benimle|bizimle|icin|daha|cok|hala|tekrar|ayrica|acaba|merhaba|selam|tesekkurler|rica|ederim|ediyorum|su|an|orada|orda|burada|baska|herhangi|sorumlu|olan|en|yakin|zamanda|bugun|sadece|yalnizca|telefonda|telefonla|sesli|destek)$/u;

/** Expressions of two words that carry one class. */
const JOINED: Readonly<Record<string, string>> = {
  "sohbet etmek": "v", "iletisim kurmak": "v", "iletisime gecmek": "v", "irtibata gecmek": "v", "temasa gecmek": "v",
  "insan kaynaklari": "x", "insan boyu": "x", "yetkili servis": "x", "yetkili bayi": "x", "yapay zeka": "Z", "sanal asistan": "Z",
  "yardim etmesi": "k", "yardim etmesini": "k", "yardim etsin": "k", "cevap vermesi": "k", "cevap vermesini": "k", "cevap versin": "k",
  "yok mu": "jq", "ne zaman": "h", "gerek yok": "-", "lazim degil": "-", "ihtiyacim yok": "-", "gerek degil": "-", "mumkun degil": "h", "istegim yok": "-",
};

const withEndings = (stems: string, endings: string) =>
  stems.split(" ").flatMap((stem) => [stem, ...endings.split(" ").map((ending) => stem + ending)]);
/** The words a request hangs on, also recognised with one typing slip. */
const SLIPS = new SlipFinder(
  [
    ...withEndings("temsilci yetkili yonetici", "ye yle yi niz nizle nize"),
    ...withEndings("danisman insan", "a la"),
    ...withEndings("biri birisi", "yle ne nle"),
    ...withEndings("gorus konus baglan ulas", "mek mak ebilir abilir"),
    ..."operator operatore operatorle musteri hizmetleri hizmetlerine destek istiyorum lazim baglayin aktarin".split(" "),
  ],
  new Set(["konular", "ulasim", "nisan"]),
);

function classOf(word: string): string {
  if (word === "ile") return "w";
  if (word === "var") return "j";
  if (/^(?:nasil|neden|niye|nicin|nereden|nerede|hangi|kimi)$/u.test(word)) return "h";
  if (/^m[iu]y[iu][mz]$/u.test(word)) return "1";
  if (/^m[iu](?:s[iu]n(?:[iu]z)?)?$/u.test(word)) return "q";
  if (WITH_MACHINE.test(word)) return "b";
  if (WANT.test(word)) return "+";
  if (REFUSE.test(word)) return "-";
  if (MY_PERSON.test(word)) return "M";
  if (TALK_WAITING.test(word)) return "v";
  if (REACH_WAITING.test(word)) return "g";
  if (TALK_ASKING.test(word)) return "c";
  if (REACH_ASKING.test(word)) return "r";
  if (TALK_COULD.test(word)) return "m";
  if (REACH_COULD.test(word)) return "n";
  if (WITH_PERSON.test(word)) return "I";
  if (PERSON.test(word)) return "P";
  if (PERSON_OWNER.test(word)) return "G";
  if (FROM_PERSON.test(word)) return "F";
  if (TO_PERSON.test(word)) return "D";
  if (PERSON_OBJECT.test(word)) return "O";
  if (PASS_ME_ON.test(word)) return "a";
  if (CALL_ME.test(word)) return "k";
  if (/^(?:(?:gorus|konus|ulas|baglan|yazis)(?:[ae]bil)?[ae]c[ae](?:k|gim|gimiz)|yardimci|[a-z]+[ae]bilecek)$/u.test(word)) return "e";
  if (/^(?:ar[ai]y|ara|yaz|don|ulas)[ae]?c[ae]k(?:lar|siniz)?$/u.test(word)) return "u";
  if (SMALL.test(word)) return "f";
  // The question may be written in one word: "bağlarmısın"
  const question = /^([a-z]{4,})m[iu]s[iu]n(?:[iu]z)?$/u.exec(word)?.[1];
  if (question !== undefined) return `${classOf(question)}q`;
  const [meant = word] = SLIPS.find(word);
  return meant === word ? "x" : classOf(meant);
}

const RULES: readonly RegExp[] = [
  // "bir temsilciyle görüşmek istiyorum", "yetkili ile konuşmam lazım"
  /(?:I|[PO]f?w)[fPx]{0,3}v[f]{0,2}(?:\+|(?=$|[|?,]))/u,
  /(?:I|[PO]f?w)[fPhx]{0,3}(?:c|m1)/u,
  // The other way round: "görüşmek istiyorum bir temsilciyle"
  /v[f]{0,2}\+[fP]{0,3}(?:I|[PO]w)/u,
  // "temsilciye bağlanmak istiyorum", "temsilciye nasıl ulaşırım"
  /D[fhx]{0,3}(?:[gv][f]{0,2}(?:\+|(?=$|[|?,]))|r|n1)/u,
  /h[f]{0,2}[PO]?D[f]{0,2}[rgn]/u,
  // "beni bir temsilciye bağlayın", "müşteri hizmetlerini bağlar mısınız"
  /[DOPI][f]{0,3}(?:a|nq)/u,
  /a[f]{0,2}D(?=$|[|?,f])/u,
  // "birine ihtiyacım var"
  /D[f]{0,2}\+j/u,
  // "bir temsilci istiyorum", "bana bir yetkili lazım"
  /(?<!Z[f]{0,2})[PO][f]{0,2}\+(?!v)/u,
  // "bir yetkili beni arasın", "birinin beni aramasını istiyorum"
  /[PO][f]{0,3}k/u,
  // "birinin beni aramasını istiyorum", "bir insanın yardım etmesini istiyorum"
  /G[fx]{0,2}k[f]{0,2}\+/u,
  // "birinden beni geri aramasını isteyebilir misiniz"
  /F[fx]{0,3}k[fx]{0,2}[q+]/u,
  // "bir çalışanla konuşmak için hangi numarayı aramalıyım"
  /(?:I|[PO]f?w)[fP]{0,3}v[f]{0,2}h/u,
  // "patronunuza söyleyin beni arasın"
  /D[fx]{1,3}k/u,
  // "bir asistanla konuşabileceğim bir numara var mı"
  /I[f]{0,2}e[fx]{0,3}j/u,
  // "biri beni ne zaman arayacak"
  /[PO][f]{0,3}h[f]{0,3}u/u,
  // "robotla konuşmak istemiyorum"
  /b[f]{0,2}v[f]{0,2}-/u,
  // "görüşebileceğim biri var mı", "temsilci var mı"
  /e[f]{0,2}(?:[PO][f]{0,2}j|O[fx]{0,2}q)/u,
  /(?:^|[|?,])[f]{0,3}P[f]{0,2}jq(?=$|[|?,f])/u,
  /P[f]{0,2}q[f]{0,2}j(?=[f]{0,2}(?:$|[|?,]))/u,
];

/** The whole message is the service: "canlı destek", "müşteri temsilcisi lütfen". */
const ONLY_THE_SERVICE = /^(?:canli destek|musteri temsilcisi|musteri hizmetleri|gercek (?:insan|kisi)|temsilci|operator)(?: (?:lutfen|acil|simdi))*$/u;

function classify(words: readonly Word[]): string {
  let classes = "";
  for (let at = 0; at < words.length; at += 1) {
    const joined = JOINED[`${words[at]!.text} ${words[at + 1]?.text ?? ""}`];
    if (joined !== undefined) {
      classes += joined;
      at += 1;
    } else {
      const { text } = words[at]!;
      if (isBreak(words[at]!)) {
        classes += text === COMMA || text === QUESTION ? text : STOP;
        continue;
      }
      classes += classOf(text);
    }
  }
  return classes;
}

/** Will, ability or "me": a menu label ("temsilciye bağlan") has none. */
const OWN_VOICE = /^(?:beni|bana|ben|bizi|istiyorum|isterim|istiyoruz|lazim|miyim|miyiz)$/u;

/** "acil durumda yöneticiyi arayın": advice to whoever reads it, unless they also speak of themself. */
const ADVICE = /\b(?:acil durum(?:da|larda|lar icin)|acil hallerde|gerekirse|gerektiginde|(?:ihtiyac(?:iniz)?|sorun(?:unuz)?) (?:olursa|varsa|halinde))\b/u;

export function asksForPersonInTurkish(words: readonly Word[], onlyInOwnVoice = false): boolean {
  const inOwnVoice = words.some((word) => OWN_VOICE.test(word.text));
  if (!inOwnVoice && (onlyInOwnVoice || ADVICE.test(words.map((word) => word.text).join(" ")))) return false;
  if (!words.some(({ text }) => MAY_BE_PERSON.test(text) || WITH_MACHINE.test(text) || text === "canli" || text === "gercek" || SLIPS.find(text).length > 0)) return false;
  const message = words.filter((word) => !isBreak(word)).map((word) => word.text);
  if (!onlyInOwnVoice && message.length <= 5 && ONLY_THE_SERVICE.test(message.join(" "))) return true;
  const classes = classify(words);
  return RULES.some((rule) => rule.test(classes));
}
