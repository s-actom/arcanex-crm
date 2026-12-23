/**
 * Does the customer ask to be put in contact with a person?
 *
 * The answer comes from the structure of the sentence and not from a list of sentences: a will
 * or a question, plus getting in contact or being passed on, plus a person or a role, in any
 * order each language allows. `person-lexicon.ts` holds the words; this file holds the rules.
 *
 * A refusal counts only when it negates the request itself: "não quero falar com atendente" is
 * a refusal, "não funciona, quero falar com atendente" and "não consigo falar com atendente"
 * are requests. Whatever the rules leave out goes to the model, which has its own tool for it.
 */
import { asksForPersonInChinese } from "@/lib/ai/handoff/person-request-chinese";
import { asksForPersonInTurkish } from "@/lib/ai/handoff/person-request-turkish";
import { isAdvice, talkedAboutIn } from "@/lib/ai/handoff/said-in-passing";
import {
  DONE_IN_PASSING,
  FORGIVEN_WORDS,
  LANGUAGES,
  PERSON_CLASSES,
  PORTUGUESE_INDEX,
  REAL_WORDS,
  WEAK_PERSON,
  WITH,
} from "@/lib/ai/handoff/person-lexicon";
import { createTagger, normalizeForMatch, splitWords, type TaggedMessage, type Word } from "@/lib/ai/handoff/tagged-text";

const tagWords = createTagger(LANGUAGES, {
  forgiven: FORGIVEN_WORDS,
  anchors: PERSON_CLASSES,
  realWords: REAL_WORDS,
});

const START = "(?:^|(?<=[|?,]))[fzsoY]{0,4}";
/** End of the clause, politeness aside. */
const END = "(?=[fzrYej]{0,4}(?:$|[-|?,]))";
/** What may stand between the will and the verb; a comma only around "please". */
const GAP = "(?:[WAJIfzosidtewqnbSYjru]|,(?=z)|(?<=z),)";
/** The same after "can" or "cannot", where a negation is a complaint and not a refusal. */
const ABLE_GAP = "(?:[WAIfzosidtewqnbSYjruNp]|,(?=z)|(?<=z),)";
/** Whatever else is said inside the clause, unless it denies it or names a machine. */
const ANYTHING = "[^|?,NpB-]";
const BEFORE_PERSON = "(?:[dYrfHh]|e(?=[dYPRGHr])){0,5}";
/** Not somebody at this company: mine, at home, or a machine. */
const OURS = "(?![frj]{0,2}(?:[ed]{0,2}[MX]|e?d?B))";
/** "someone who can help" is somebody here, "someone who bought it" is not. */
const ANY_OURS = `${OURS}(?![fr]{0,2}q(?![fosSNiA]{0,4}[LlCcTJVm]|A[fz]{0,2}(?:$|[-|?,])))`;
const PERSON = `(?:${BEFORE_PERSON}(?:[PRH]${OURS}|[GQ]${ANY_OURS}))`;
/** Said of a role, or of a person stressed as real. */
const ROLE = `(?:${BEFORE_PERSON}(?:[PR]P?${OURS}|(?<=r)G${ANY_OURS}|G(?=r)${ANY_OURS}))`;
/** Portuguese writes "to" as a bare "a", the same as an article: "passe-me a um colega". */
const TO = "(?:[wtd]{0,2}[wt]d{0,2}|dd)";

/** Helping or attending the customer, and not the customer's mother. */
const WITH_ME = "[fdsSiAz]{0,3}(?:o[fiA]{0,2}[lL]|[lL][fz]{0,2}o|m)";

const RULES = [
  // "quero falar com uma pessoa", "I would like to speak to your manager"
  `W${GAP}{0,6}[Cc][fzou]{0,3}[wt]${PERSON}`,
  // "posso falar com alguém", "como falo com um humano", "não consigo falar com ninguém daí"
  `A${ABLE_GAP}{0,6}[Cc][fzou]{0,3}[wt]${PERSON}`,
  // The subject comes in between: "quero falar sobre a minha encomenda com um colega"
  `[WA]${ANYTHING}{0,6}[Cc][^|?,NpBqWA-]{0,6}w${PERSON}`,
  `(?:W${GAP}{0,6}|A${ABLE_GAP}{0,6})J[fzwt]{0,2}${PERSON}`,
  `(?:W${GAP}{0,6}|A${ABLE_GAP}{0,6})F${ROLE}`,
  // The clause is the contact itself: "falar com atendente"
  `${START}C[fz]{0,2}[wt]${PERSON}`,
  `g[fz]{0,2}w${PERSON}`,
  // "quero o meu caso visto por uma pessoa", "não consigo falar com ninguém"
  `W${GAP}{0,3}[Mdx]{1,3}[iA]{0,2}C[fz]{0,2}w${ROLE}`,
  `A${ABLE_GAP}{0,6}[Cc][fzou]{0,3}[wt]O`,
  `[WA]${GAP}{0,3}F[df]{0,2}[QG]j`,
  // "quero falar com quem gere a loja"
  `[WA]${GAP}{0,6}[Cc][fzou]{0,3}wq[xif]{1,2}(?:[ed]{0,2}[HR]|${END})`,
  // "quero uma chamada de uma pessoa a sério"
  `W[dfzo]{0,3}C[fz]{0,2}e${ROLE}${END}`,
  // "avisa o gerente que quero falar com ele"
  `[iI][fzwtde]{0,3}${BEFORE_PERSON}[PR]${OURS}[fzq]{0,2}s?[WA]${GAP}{0,3}x?[Cc](?![fz]{0,2}w?[ed]{0,2}M)`,
  // Passing on: "me passa para um atendente", "transfer me to an agent", "pode transferir para um humano"
  `o[Afizs]{0,3}[TUDJ][ofzCcdHtuj]{0,4}${TO}${PERSON}`,
  `[TD][fz]{0,1}(?:o|d?C)[fzCcdtu]{0,4}(?:${TO}${PERSON}|dQ${ANY_OURS})`,
  `U[ofzCdtuMWVTU]{0,4}${TO}${PERSON}`,
  `${START}(?:oU|Uo)${END}`,
  // The person as the object: "passe-me o gerente", "get me a human"
  `(?:o[Afizs]{0,3}[TUDJ]|[TD][fz]{0,1}o|U)[fzd]{0,2}${ROLE}`,
  `(?:o[Afizs]{0,3}D|Do)[fzd]{0,2}[GQ]${ANY_OURS}(?=[fzreYHdS]{0,4}(?:q?A[fz]{0,2})?(?:$|[-|?,])|[f]{0,2}q[fo]{0,2}[Ll])`,
  // Calling somebody over: "chama um atendente", "pode chamar o gerente"; "a gente chama" tells
  `(?:(?:^|(?<=[|?,]))[fzoY]{0,4}|[WAN]${ABLE_GAP}{0,5})[KV][ofzwt]{0,3}${BEFORE_PERSON}(?:P${OURS}|(?<=r)G|G(?=r)|Q(?=r)|[GQ]${END}|R${OURS}(?=[frj]{0,2},?z))`,
  // "chama o gerente", "call the manager", with nothing else said
  `${START}[KV][ofzwt]{0,3}${BEFORE_PERSON}R${OURS}${END}`,
  // "get somebody else"
  `${START}D[fz]{0,2}${BEFORE_PERSON}[GQ]${OURS}${END}`,
  `(?:W${GAP}{0,5}|A${ABLE_GAP}{0,5})V[ofzwt]{0,3}${BEFORE_PERSON}[PRG]${ANY_OURS}`,
  // Wanting one: "quero um atendente", "necesito una persona real", "I need someone to talk to"
  `W[fzsdeoYrqi]{0,4}${BEFORE_PERSON}(?:[PR]P?|G)${OURS}(?:${END}|(?=[fzrj]{0,2}[tqwe](?:[fodsSiAz]{0,4}[Cc]|${WITH_ME})))`,
  `W[fzsdeoYr]{0,4}[dr]{0,2}Q[fz]{0,2}[wtq]{1,2}[fsoi]{0,2}A?C`,
  `W[teofz]{0,3}Q(?:${END}|[ed]{1,2}Y?[PRH])`,
  // "bota um humano pra falar comigo", "get your manager on the line"
  `(?:${START}|[WA]${GAP}{0,3})[TDKV][fzd]{0,2}${BEFORE_PERSON}[PRGQ][fzj]{0,2}[tqwe]{0,2}[fsSiA]{0,2}(?:[CcL][fzw]{0,2}o|o[CcLl]|m)`,
  `(?:${START}|[WA]${GAP}{0,3})[TDKV][fzd]{0,2}(?:${ROLE}|${BEFORE_PERSON}[GQ])j`,
  // "llame a su supervisor"
  `${START}[KV][td]{0,2}Y[PRH]${END}`,
  // "me passa pra um": the person was named before
  `o[Afizs]{0,3}k(?=d${END})`,
  // "passa pro supervisor"
  `${START}k[dY]{0,2}${ROLE}${END}`,
  `(?:o[Afizs]{0,3}|[WA]${GAP}{0,3})k${PERSON}`,
  // "com quem posso falar", "who can I talk to"
  `wq[PRGH]?[eSYdHf]{0,4}A[sfi]{0,2}C`,
  // "um atendente, por favor"
  `${START}[drfg]{0,4}(?:[PR]P?|(?<=r)G|G(?=r))[frj]{0,2},?[fr]{0,2}z[fzr]{0,3}(?=$|[|?,])`,
  // "con un humano, por favor"
  `${START}w${ROLE}(?=[frj]{0,2},?z)`,
  `(?:^|(?<=[|?,]))[fs]{0,2}z[fz]{0,2},?w${ROLE}${END}`,
  // Asking whether there is one: "tem alguém com quem eu possa falar", "is an agent available"
  `E[fzdSYro]{0,4}${BEFORE_PERSON}[PRGQH][fzrjeHYdP]{0,4}[wtq]{0,2}[fosSiwtdA]{0,5}(?:[CL]|c(?!i?x))`,
  `E[fzdSYro]{0,4}${BEFORE_PERSON}[PRGQ][fzrjeHYd]{0,4}[qt](?=[fA]{0,2}o|[fA]{0,3}lo)[foA]{0,4}l`,
  `E[fzdSYro]{0,4}${BEFORE_PERSON}(?:PP?|(?<=r)[GH]|G(?=r)|Q(?=[e]?[rP]))[fzreNP]{0,3}(?:j|(?=\\?)(?!\\?a))`,
  // "tem alguém aí?", "não há ninguém que me atenda?"
  `E[fzdS]{0,2}[QO][fzj]{1,3}(?=\\?)`,
  `NEt?O[fz]{0,3}[tq][fzoA]{0,3}[LlC]`,
  // "is there a person or is it just a bot?", "ninguém pode me ajudar?"
  `E[fzd]{0,2}[GQPO][^|?]{1,6}B(?=[fz]{0,2}\\?)`,
  `B[^|?]{0,6}E[fzd]{0,2}[GQPO](?=[fzj]{0,3}\\?)`,
  `O[fz]{0,2}A[fz]{0,2}o[LlC](?=[^|,?]{0,3}\\?)`,
  `${START}QP${END}`,
  `${START}i?Q[fj]{1,2}(?=$|[|?,]|t)`,
  // "alguém me vai ligar?"
  `Q[ifsAq]{0,3}(?:o[ifA]{0,2}[LVKJT]|[LVKJ][fz]{0,2}o|m)[fz]{0,1}(?=\\?)`,
  // "têm um número em que eu fale com alguém?"
  `E[^|?,NB-]{0,5}[qA][sfiA]{0,3}[Cc][fz]{0,2}[wt]${PERSON}`,
  // "quero falar com o vosso gabinete de apoio": whatever it is, it is yours
  `[WA]${GAP}{0,6}[Cc][fzou]{0,3}[wt]d?Yx`,
  // "está aí alguém que me possa responder?", "is anyone there who can answer a question?"
  `[EidA][^|?,NMB-]{0,4}Q[fzeHYdrS]{0,4}q[fo]{0,2}A[fo]{0,2}[LCJ]`,
  `[Ei]Q[fz]{1,2}A[fo]{0,2}[LCJ]`,
  // "send my question to a real person", "gostaria de expor o meu problema a um responsável"
  `(?:[TUDI]|[WA]${ANYTHING}{0,4})[fzd]{0,2}u[fz]{0,2}${TO}${ROLE}`,
  // "arranjem-me alguém que perceba do assunto"
  `(?:o[Afizs]{0,3}D|D[ow])[fzd]{0,2}[GQ]${OURS}(?=[f]{0,2}q[^|?,NM-])`,
  // "someone I can talk to", "alguien con quien pueda hablar", "find me somebody to talk to"
  `[DEWFTK][^|?]{0,5}Q[wqs]{0,3}A[fiso]{0,2}C`,
  `(?:[DEWFTK][fzdo]{0,2}Q[wqt]{1,2}|Qwq)[so]{0,2}C(?![fz]{0,2}[wt][^|?,]{0,2}[xMX])`,
  // "me liga alguém aí"
  `o[Afizs]{0,3}[LCJVKT][fz]{0,1}${BEFORE_PERSON}[GQP]${OURS}${END}`,
  // Being called or attended by one: "alguém pode me ligar", "que me atienda una persona"
  `[WA]${GAP}{0,3}${BEFORE_PERSON}[PRGQ][fzeHYdrS]{0,4}[Aifzdq]{0,3}o[Aifzd]{0,2}[LTCcJVKUDlx]`,
  // "quero que uma pessoa olhe o meu caso", "I'd like someone to explain my bill"
  `(?:W${ANYTHING}{0,3}${BEFORE_PERSON}[PRGQ]|A${ANYTHING}{0,3}${BEFORE_PERSON}[PRG])[fzeHYdrS]{0,4}[Aifzdwt]{0,3}[xlLC][wtfzd]{0,2}u`,
  // The same with a verb nobody listed: "could somebody walk me through it", "que un técnico se ponga en contacto conmigo"
  `[WA]${GAP}{0,3}${BEFORE_PERSON}[PRGQ][fzeHYdrS]{0,4}[Aifz]{0,2}(?:xo|L[tfz]{0,2}[wt]?o|x{0,2}C[fzw]{0,2}o)`,
  `(?:${START}(?:i[wt]?|q)|t)${BEFORE_PERSON}[PRGQ][fzeHYdqt]{0,3}o[LTCcJVK]`,
  `[WA]${GAP}{0,3}${BEFORE_PERSON}[PRGQ][fzeHYdrS]{0,4}[Aifzdwt]{0,3}(?:[LVJ][fz]{0,2}(?:o|w[od]|u|d?C)|L(?:${END}|[ed]{0,2}[uCB])|l[fzd]{0,2}(?:wo|u|C))`,
  `(?:${START}|q)${BEFORE_PERSON}[PRGQ][fzeHYdrS]{0,4}o?A[fizoS]{0,3}[LTCcJVK][fz]{0,2}(?:o|(?<=o[AfizLTCcJVK]{0,5}))`,
  `(?:[WAq]${GAP}{0,3}|${START})q[ofsSd]{0,3}[LlVJTUK][ofzwt]{0,3}${BEFORE_PERSON}[PRGQ]${ANY_OURS}`,
  `Wqi?${BEFORE_PERSON}[PRGQ][fzeHYd]{0,3}[Aifz]{0,2}(?:[Ll](?:[uoM]|(?=[|?,]|$))|C[uo])`,
  `(?:W${GAP}{0,3}|A${ABLE_GAP}{0,3})${BEFORE_PERSON}(?:[PR]|G)[fz]{0,2}[wtA]?[fiz]{0,2}l[fz]{0,2}o`,
  // "peça ao gerente para falar comigo", "have an agent call me"
  `${START}[iI]?[wt]{0,2}${BEFORE_PERSON}[PRGQ][fzwt]{0,2}(?:[LVJ][fzwt]{0,2}o|m)`,
  `${START}[iI][wt]{0,2}${BEFORE_PERSON}[PRGQ][fzwt]{0,2}[Cc][fzw]{0,2}o`,
  // "podem pedir a um técnico para me ligar", "have one of your agents email me"
  `I[fzwtde]{0,3}${BEFORE_PERSON}[PRGQ][fzeHYdrS]{0,4}[qtweAfi]{0,3}(?:o[fz]?[LlCcTJVKUDx]|[LVJCc][fzwt]{0,3}o|xo|m)`,
  `[WA]${GAP}{0,3}[DTK]?${BEFORE_PERSON}[PRGQ][fzeHYdrwt]{0,4}[Aifz]{0,2}m`,
  `(?:${START}|q)${BEFORE_PERSON}[PRGQ][fzeHYdrS]{0,4}A[Sifz]{0,2}(?:m|L(?:${END}|[ed]{0,2}[uCB]))`,
  `(?:o[fz]?A[ofz]{0,2}|A[fz]{0,2}o[fz]{0,2})[LlVJ][fz]{0,2}${BEFORE_PERSON}[PRGQ]${ANY_OURS}`,
  // "quem é que me pode atender?"
  `${START}q[iqf]{0,3}(?:o[Af]{0,2}|A[f]{0,2}o?[f]{0,2})L(?!${ANYTHING}{0,2}[xuM])`,
  // "ajudem-me com uma pessoa a sério", "dá-me o contacto de um comercial"
  `[LlTDK]ow${ROLE}`,
  `(?:U|oT)d?C[fr]{0,2}e${ROLE}`,
  `[WA]${GAP}{0,3}m[fz]{0,2}${BEFORE_PERSON}[PRG]${ANY_OURS}`,
  // Not wanting a machine to talk to, or being tired of it, is wanting a person: "não quero falar com um robô"
  `(?:N${ABLE_GAP}{0,5}|v[fz]{0,2})[Cc][fz]{0,2}[wt][dfrY]{0,3}B`,
].map((source) => new RegExp(source, "gu"));

/**
 * Any verb will do when it is done with one of the staff: "gostaria de resolver isto com o
 * responsável", "I want to raise it with the manager". `isDoneWithStaff` reads the words.
 */
const WITHIN = "[^|?,NpBHXM-]{0,8}";
const DONE_WITH_STAFF = new RegExp(
  `(?:W${WITHIN}w[dYrf]{0,3}(?:[PR]|(?<=r)G|Q[edx]{1,2}Y?[HP])|A${WITHIN}w[dYrf]{0,3}(?:R|(?<=r)G))${OURS}`,
  "gu",
);

/** "no", then only small words, and the request starts: "no me pases", "ne me passez pas". */
const REFUSED = /N[Nofdizp]{0,4}(?:b[qsof]{0,3})?$/u;
/** The refusal reaches the verb through another one: "não preciso que me passem", "no need to". */
const REFUSED_THROUGH_WILL = /[Np](?:[Nofdipsz]{0,3}(?:b[qsof]{0,3})?[Wnb]|[^NWA|,?]{1,3}n)[NpqtewodsfinS]{0,5}$/u;
/** "no quiero que me llame un asesor", where the match itself starts at the negation; not wanting a machine is a request. */
const NOT_WANTED = /^N[^A]{0,4}[Wn].*[^B]$/u;
/** "por que não me passam?" and "vocês não me passam" complain about not getting a person. */
const COMPLAINT = /(?:y|(?<!W[qf]{0,2})[SO])[fsS]{0,2}N[of]{0,3}$/u;
/** "quero falar com atendente não": Brazilian Portuguese repeats or moves the negation to the end. */
const REFUSED_AFTER = /^(?:[fzou]{0,2}[wt]{1,2}[dYr]{0,2}[PRGQH]r?)?[fz]{0,2}N[fz]{0,3}(?:$|[-|,])/u;
const LOOK_BACK = 16;

/** An older pattern may start at the person: "não quero falar com [um humano de verdade]". */
const VERB_BEFORE_PERSON = /(?:[CcJTUDKVF][fzoudwt]{0,5}|k)$/u;

function isRefused(tags: string, start: number, end: number, language: number): boolean {
  let before = tags.slice(Math.max(0, start - LOOK_BACK), start);
  if (PERSON_CLASSES.includes(tags[start]!)) before = before.replace(VERB_BEFORE_PERSON, "");
  const first = tags[start]!;
  if (language === PORTUGUESE_INDEX && REFUSED_AFTER.test(tags.slice(end, end + LOOK_BACK))) return true;
  if (first === "N") return NOT_WANTED.test(tags.slice(start, end));
  if (first === "A" || first === "E") return false;
  if (COMPLAINT.test(before)) return false;
  if (REFUSED.test(before) || (first === "W" && before.endsWith("p"))) return true;
  return first !== "W" && REFUSED_THROUGH_WILL.test(before);
}

/** The customer's own words, and not a menu label: they say what they want, or say "me". */
const IN_OWN_VOICE = /^[WAoN]|o/u;

function isDoneWithStaff({ wordAt }: TaggedMessage, words: readonly Word[], request: string, start: number): boolean {
  const said = Array.from(request, (_, at) => words[wordAt[start + at]!]!.text);
  const link = request.lastIndexOf("w");
  return (
    WITH.test(said[link]!) &&
    !(request.endsWith("P") && WEAK_PERSON.test(said.at(-1)!)) &&
    !said.slice(1, link).some((word) => DONE_IN_PASSING.test(word))
  );
}

/** "chama o gerente", "call an agent": an order with no "me" and no will may be meant for the reader. */
const CALLS_SOMEBODY_OVER = /^[fzsoY]{0,4}[KV]/u;

function hasRequest(
  message: TaggedMessage,
  words: readonly Word[],
  normalized: string,
  language: number,
  onlyInOwnVoice: boolean,
): boolean {
  const { tags, wordAt } = message;
  const isForTheReader = (request: string, start: number) =>
    CALLS_SOMEBODY_OVER.test(request) &&
    isAdvice(normalized, words[wordAt[start]!]!.start, words[wordAt[start + request.length]!]?.start ?? normalized.length);
  const matches = (rule: RegExp, holds: (request: string, start: number) => boolean = () => true) => {
    rule.lastIndex = 0;
    for (let match = rule.exec(tags); match !== null; match = rule.exec(tags)) {
      const [request] = match;
      const start = match.index;
      if (
        !isAskedOfSomebodyElse(tags, start) &&
        !isRefused(tags, start, start + request.length, language) &&
        (!onlyInOwnVoice || IN_OWN_VOICE.test(request)) &&
        !isForTheReader(request, start) &&
        holds(request, start)
      ) {
        return true;
      }
      rule.lastIndex = start + 1;
    }
    return false;
  };
  return (
    RULES.some((rule) => matches(rule)) ||
    matches(DONE_WITH_STAFF, (request, start) => isDoneWithStaff(message, words, request, start))
  );
}

/** "if you want to talk to a person" offers one; it does not ask for one. */
const isAskedOfSomebodyElse = (tags: string, start: number) => tags[start] === "W" && tags[start - 1] === "S";

/** A message that is only the name of the service, said by nobody who is talking about it. */
const ONLY_THE_SERVICE =
  /^\W*(?:human[oa]?|humaine?|agente?|representative|operator|(?:live|human|real) (?:agent|support|person|human|chat)|(?:agente|asesor|atendente|operador) humano|atencion humana)\W*$/u;

/** True when the message asks for a person in one of the served languages. */
export function asksForPerson(text: string): boolean {
  const normalized = normalizeForMatch(text);
  return ONLY_THE_SERVICE.test(normalized) || findRequest(normalized, false);
}

/** The same, for text next to a menu: a label ("falar com atendente") does not count, a will does. */
export function asksForPersonInOwnVoice(text: string): boolean {
  return findRequest(normalizeForMatch(text), true);
}

function findRequest(normalized: string, onlyInOwnVoice: boolean): boolean {
  if (asksForPersonInChinese(normalized, onlyInOwnVoice)) return true;
  const words = splitWords(normalized);
  return (
    asksForPersonInTurkish(words, onlyInOwnVoice) ||
    tagWords(words).some((message, language) => message !== null && hasRequest(message, words, normalized, language, onlyInOwnVoice))
  );
}

/**
 * The patterns the product already had, minus the refusals.
 *
 * They run on the whole normalised message. A match counts unless the customer is negating that
 * very request, judged on the same word classes as the rules above.
 */
export function matchesUnrefused(patterns: readonly RegExp[], normalized: string): boolean {
  let words: ReturnType<typeof splitWords> | undefined;
  let tagged: TaggedMessage | null | undefined;
  return patterns.some((pattern) => {
    pattern.lastIndex = 0;
    for (let match = pattern.exec(normalized); match !== null; match = pattern.exec(normalized)) {
      words ??= splitWords(normalized);
      tagged ??= tagWords(words)[PORTUGUESE_INDEX];
      if (tagged == null) return true;
      const start = tagAt(tagged, words, match.index + (/^\W*/u.exec(match[0])?.[0].length ?? 0));
      const end = tagAt(tagged, words, match.index + match[0].length);
      if (!isRefused(tagged.tags, start, end, PORTUGUESE_INDEX)) return true;
      pattern.lastIndex = Math.max(match.index + 1, pattern.lastIndex);
    }
    return false;
  });
}

/** Somebody of the team, and not a robot or nobody. */
const NAMES_PERSON = /[PRGQH]/u;
/** "estou sem atendente", "nem atendente vocês têm": the negation is of having one. */
const NONE_THERE = /N[fdr]{0,2}$/u;
/** But "sem atendente, por favor", with nothing else in the clause, refuses. */
const ONLY_REFUSES = [/(?:^|[|?,-])[fzr]{0,3}N[fdr]{0,2}$/u, new RegExp(`^${END}`, "u")] as const;

/**
 * Is `word` in the message without the customer asking for that person?
 *
 * They refuse the person ("não quero falar com atendente"), or talk about one ("sou atendente de
 * farmácia"). It is for the words a company chose to hand over on. A word that does not name a
 * person ("cancelar") always counts: the company wants to know about it wherever it appears.
 */
export function namesWithoutAsking(text: string, word: string): boolean {
  const normalized = normalizeForMatch(text);
  const wanted = normalizeForMatch(word);
  let at = normalized.indexOf(wanted);
  if (at === -1) return false;
  const words = splitWords(normalized);
  const readings = tagWords(words);
  const isTalkedAbout = talkedAboutIn(normalized);
  for (; at !== -1; at = normalized.indexOf(wanted, at + 1)) {
    const talkedAbout = isTalkedAbout(at, at + wanted.length);
    const doesNotAsk = readings.some((message, language) => {
      if (message === null) return false;
      const start = tagAt(message, words, at);
      const end = tagAt(message, words, at + wanted.length);
      const before = message.tags.slice(Math.max(0, start - LOOK_BACK), start);
      const onlyRefuses = ONLY_REFUSES[0].test(before) && ONLY_REFUSES[1].test(message.tags.slice(end, end + LOOK_BACK));
      return (
        NAMES_PERSON.test(message.tags.slice(start, end)) &&
        (talkedAbout || ((onlyRefuses || !NONE_THERE.test(before)) && isRefused(message.tags, start, end, language)))
      );
    });
    if (!doesNotAsk) return false;
  }
  return true;
}

/** The class that stands for the word at `position` of the message, by bisection. */
function tagAt({ wordAt }: TaggedMessage, words: readonly { readonly start: number }[], position: number): number {
  let low = 0;
  let high = wordAt.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (words[wordAt[middle]!]!.start < position) low = middle + 1;
    else high = middle;
  }
  return low;
}
