import {
  CHINESE, COMMON, DOUBTFUL_ALONE, ENGLISH, EXIT_ALONE, FRENCH, PORTUGUESE, SPANISH, TURKISH, type Vocabulary,
} from "./vocabulary";

/**
 * Reads a message as a sequence of concepts instead of matching phrases.
 *
 * Every word becomes one concept letter ("não" = N, "quero" = W, "receber" = r,
 * "mensagens" = M). Two questions are then asked about the resulting string:
 *
 *  - `request`: is the WHOLE message the request? True only when every word is known and,
 *    without greetings, courtesy, urgency and insistence, nothing is left but a request.
 *    One unknown word is enough to say no, so a sentence nobody foresaw never blocks.
 *  - `doubt`: does one sentence put a refusal, a stop or an exit next to a message, a
 *    contact, a list, a number or advertising?
 *
 * The rules are the same for every language; a language only brings its words, which live in
 * `./vocabulary` with the meaning of each letter.
 */

interface Lexicon {
  codes: ReadonlyMap<string, string>;
  /** Words of the longest entry starting with this word. */
  reach: ReadonlyMap<string, number>;
  /** One-letter-off forms of the long words, for typing mistakes. */
  near: ReadonlyMap<string, string>;
  /** The long words by how they sound, for spelling mistakes ("resivir", "mensajem"). */
  sounds: ReadonlyMap<string, string>;
  headFinal: boolean;
  /** Pronouns written glued to the verb ("mandarme"). */
  glued: boolean;
  /** An order has no subject: "you never write" is not "never write". */
  imperativeFirst: boolean;
  /** The infinitive looks like the present: "I do not receive" / "to receive". */
  bareInfinitive: boolean;
  infinitive: RegExp | null;
  /** Endings a noun takes ("liste", "listenizdeki"). */
  cases: RegExp | null;
}

const MIN_FUZZY = 6;
const FUZZY_CODES = /^[NWVSLEQCsizarMOTU~^ ]+$/;
/** Letters people write one for the other in Portuguese, Spanish and French. */
const soundOf = (word: string): string =>
  word.replace(/h/g, "").replace(/qu|k/g, "c").replace(/c(?=[ei])|z|ss/g, "s").replace(/v/g, "b")
    .replace(/j/g, "g").replace(/y/g, "i").replace(/m(?![aeiou])/g, "n");
const without = (word: string): string[] => Array.from(word, (_, i) => word.slice(0, i) + word.slice(i + 1));

function lexicon(
  vocabularies: readonly Vocabulary[],
  options: { headFinal?: boolean; glued?: boolean; imperativeFirst?: boolean; bareInfinitive?: boolean; infinitive?: RegExp; cases?: RegExp } = {},
): Lexicon {
  const codes = new Map<string, string>();
  const reach = new Map<string, number>();
  const near = new Map<string, string>();
  const sounds = new Map<string, string>();
  for (const vocabulary of vocabularies) {
    for (const [code, list] of Object.entries(vocabulary)) {
      for (const entry of list.split(",")) {
        if (entry === "") continue;
        const words = entry.split(" ");
        codes.set(entry, code);
        reach.set(words[0]!, Math.max(reach.get(words[0]!) ?? 1, words.length));
      }
    }
  }
  for (const [entry, code] of codes) {
    if (entry.length < MIN_FUZZY || entry.includes(" ") || !FUZZY_CODES.test(code)) continue;
    for (const shorter of without(entry)) if (!codes.has(shorter)) near.set(shorter, entry);
    sounds.set(soundOf(entry), entry);
  }
  return {
    codes, reach, near, sounds,
    headFinal: options.headFinal ?? false,
    glued: options.glued ?? false,
    imperativeFirst: options.imperativeFirst ?? false,
    bareInfinitive: options.bareInfinitive ?? false,
    infinitive: options.infinitive ?? null,
    cases: options.cases ?? null,
  };
}

const LEXICONS: readonly Lexicon[] = [
  lexicon([COMMON, PORTUGUESE], { glued: true, infinitive: /[aeio]r$/ }),
  lexicon([COMMON, SPANISH], { glued: true, infinitive: /[aei]r(?:me|se|lo|la)?$/ }),
  lexicon([COMMON, ENGLISH], { imperativeFirst: true, bareInfinitive: true }),
  lexicon([COMMON, FRENCH], { imperativeFirst: true, infinitive: /(?:er|ir|re)$/ }),
  lexicon([COMMON, TURKISH], {
    headFinal: true,
    infinitive: /m[ae]k$/,
    cases: /^(?:l[ae]r)?(?:[iu]?(?:m|n)(?:[iu]z)?|s?[iu])?(?:y?[iuae]|n?[dt][ae]n?(?:ki)?|n[iue]n?|[iu]n|y?l[ae])?$/,
  }),
];
const CHINESE_LEXICON = lexicon([COMMON, CHINESE]);
const LONGEST_CHINESE = 6;

const FOLDED: ReadonlyMap<string, string> = new Map(
  Array.from("發发訊讯聯联繫系絡络擾扰騷骚請请們们給给單单刪删號号碼码簡简廣广訂订閱阅別别夠够煩烦為为嗎吗從从電电話话說说過过還还後后應应關关閉闭這这個个傳传資资對对謝谢絕绝無无銷销來来時时間间週周會会價价錢钱機机東东樣样內内馬马終终經经組组垃垃圾圾".match(/../gu) ?? [], (pair) => [pair[0]!, pair[1]!] as const),
);

export interface Token {
  word: string;
  /** Offset right after the word, in the prepared text. */
  end: number;
  code: string;
  /** A verb this language knows as told, not asked: "recebi", "arrived". */
  fact?: boolean;
}

export interface Reading {
  tokens: readonly Token[];
  unknown: number;
  request: boolean;
  doubt: boolean;
}

const HAN = /\p{Script=Han}/u;
const PIECES = /\p{Script=Han}+|[\p{L}\p{N}]+|[.!?。！？;；\n]|[,，、:：()…]/gu;

function chineseTokens(piece: string, start: number): Token[] {
  const tokens: Token[] = [];
  const text = Array.from(piece, (c) => FOLDED.get(c) ?? c).join("");
  let at = 0;
  let lost = false;
  while (at < text.length) {
    let size = Math.min(LONGEST_CHINESE, text.length - at);
    while (size > 1 && !CHINESE_LEXICON.codes.has(text.slice(at, at + size))) size -= 1;
    const word = text.slice(at, at + size);
    const code = CHINESE_LEXICON.codes.get(word);
    const previous = tokens.at(-1);
    // Characters nobody knows, side by side, are one unknown word.
    if (code === undefined && lost && previous) {
      tokens[tokens.length - 1] = { word: previous.word + word, end: start + at + size, code: "u" };
    } else {
      tokens.push({ word, end: start + at + size, code: code ?? "u" });
    }
    lost = code === undefined;
    at += size;
  }
  return tokens;
}

const GLUED = /(me|nos|melo|les?|l[oa]s?)$/;

/** One word: as written, with its glued pronoun taken off, or one letter away from a known word. */
function codeOf(word: string, lex: Lexicon): string {
  const exact = lex.codes.get(word);
  if (exact !== undefined) return exact;
  if (/^\d+$/.test(word)) return "#";
  const glued = lex.glued ? GLUED.exec(word) : null;
  if (glued) {
    const verb = lex.codes.get(word.slice(0, glued.index));
    if (verb !== undefined && /^(?:[sizakrEQ]|[*]a)$/.test(verb)) return verb.replace("*", "") + (/^[mn]/.test(glued[1]!) ? "P" : "3");
  }
  for (let size = word.length - 1; lex.cases && size >= 3; size -= 1) {
    const noun = lex.codes.get(word.slice(0, size));
    if (noun !== undefined && /^[MOTmUdBbC3KV]$/.test(noun) && lex.cases.test(word.slice(size))) return noun;
  }
  if (word.length >= MIN_FUZZY - 1 && word.length <= 24) {
    const known = lex.near.get(word) ?? lex.sounds.get(soundOf(word)) ?? without(word).find((s) => lex.codes.has(s) && s.length >= MIN_FUZZY - 1);
    const other = known ?? without(word).map((s) => lex.near.get(s)).find((k) => k !== undefined && k[0] === word[0]);
    const code = other === undefined ? undefined : lex.codes.get(other);
    if (code !== undefined && FUZZY_CODES.test(code)) return code;
  }
  // Turkish refuses with an ending, whatever the verb.
  if (lex.headFinal && /m[ae]yin(?:iz)?$/.test(word)) return "N";
  return lex.infinitive?.test(word) ? "j" : "u";
}

/**
 * What a word may be part of: 1 a refusal or a stop, 2 what is refused, 3 a way out, which needs
 * nothing else.
 */
const signOf = (code: string): number =>
  /[EQL0]/.test(code) ? 3 : (/[NXYSCxJ2^]/.test(code) ? 1 : 0) | (/[MOTKcUDVZszakirB]/.test(code) ? 2 : 0);
/** An expression is known by its longest word, and a Chinese one by its first character. */
const SIGNS: ReadonlyMap<string, number> = LEXICONS.concat(CHINESE_LEXICON).reduce((signs, { codes }) => {
  for (const [entry, code] of codes) {
    const word = HAN.test(entry) ? entry[0]! : entry.split(" ").reduce((a, b) => (b.length > a.length ? b : a));
    signs.set(word, (signs.get(word) ?? 0) | (code === "S" && word === entry ? 3 : signOf(code)));
  }
  return signs;
}, new Map<string, number>());
const SCANNED = /[.!?。！？;；\n]|\p{Script=Han}|[\p{L}\p{N}]+/gu;
const ENDS: ReadonlySet<string> = new Set(".!?。！？;；\n");
/** Characters between a refusal and what is refused. */
const REACH = 80;
/** Words kept before the one that completes the pair, and characters kept in all. */
const WORDS_BEFORE = 12;
const PASSAGE = 320;
/** Words outside the vocabulary looked at one by one, for endings and typing mistakes. */
const MOST_NEW_WORDS = 400;
const LONGEST_NEW_WORD = 16;
/** A piece costs as much to read as this many characters of ordinary writing. */
const PIECE_COST = 5;

/** The passages of a long text that may hold a request, each once, up to about `limit` characters. */
export function passages(text: string, limit: number): string {
  const picked = new Set<string>();
  const learnt = new Map<string, number>();
  let size = 0;
  let recent: number[] = [];
  let from = -1;
  let refusal = -Infinity;
  let topic = -Infinity;
  const signs = (word: string): number => {
    const known = SIGNS.get(FOLDED.get(word) ?? word) ?? learnt.get(word);
    if (known !== undefined || learnt.size >= MOST_NEW_WORDS || word.length > LONGEST_NEW_WORD) return known ?? 0;
    const sign = LEXICONS.reduce((all, lex) => all | signOf(codeOf(word, lex)), 0);
    learnt.set(word, sign);
    return sign;
  };
  const pick = (end: number): void => {
    const passage = `${text.slice(from, end)}.\n`;
    if (!picked.has(passage)) size += Math.max(passage.length, PIECE_COST * (passage.match(PIECES)?.length ?? 0));
    picked.add(passage);
  };
  for (const { 0: word, index } of text.matchAll(SCANNED)) {
    const ends = ENDS.has(word);
    if (from >= 0) {
      if (!ends && index - from < PASSAGE) continue;
      pick(index);
      if (size >= limit) break;
    }
    if (ends || from >= 0) {
      recent = [];
      from = -1;
      refusal = topic = -Infinity;
    }
    if (ends) continue;
    recent.push(index);
    if (recent.length > WORDS_BEFORE) recent.shift();
    const sign = signs(word);
    if (sign & 1) refusal = index;
    if (sign & 2) topic = index;
    if (Math.abs(refusal - topic) <= REACH) from = Math.min(refusal, topic, recent[0]!);
  }
  if (from >= 0 && size < limit) pick(text.length);
  return [...picked].join("");
}

/** Portuguese and Spanish chat shorthand that hides a phrase: "parem d me mandar". */
const SHORT: ReadonlyMap<string, string> = new Map([["d", "de"], ["m", "me"]]);

function tokenize(text: string, lex: Lexicon): Token[] {
  const full = (word: string): string => (lex.glued && SHORT.get(word)) || word;
  const pieces = [...text.matchAll(PIECES)].map((m) => ({ word: full(m[0]), end: m.index + m[0].length, start: m.index }));
  const tokens: Token[] = [];
  for (let i = 0; i < pieces.length; ) {
    const { word, end, start } = pieces[i]!;
    if (/^[.!。！;；\n]$/.test(word)) tokens.push({ word, end, code: "/" });
    else if (/^[?？]$/.test(word)) tokens.push({ word, end, code: "?" });
    else if (/^[,，、:：()…]$/.test(word)) tokens.push({ word, end, code: "|" });
    else if (HAN.test(word)) tokens.push(...chineseTokens(word, start));
    else {
      let size = Math.min(lex.reach.get(word) ?? 1, pieces.length - i);
      const phrase = () => pieces.slice(i, i + size).map((p) => p.word).join(" ");
      while (size > 1 && !lex.codes.has(phrase())) size -= 1;
      const last = pieces[i + size - 1]!;
      tokens.push({ word: phrase(), end: last.end, code: size > 1 ? lex.codes.get(phrase())! : codeOf(word, lex) });
      i += size;
      continue;
    }
    i += 1;
  }
  return tokens;
}

const BREAK = /[|/?]/;
const NEARBY = 6;
const NOW: ReadonlySet<string> = new Set("agora,ahora,now,right now,maintenant,simdi,现在".split(","));

/** What the clause said before the word being read. */
interface Heard {
  negated: boolean;
  stopped: boolean;
  /** A wish, a stop or a consent: the verb after it is asked for, not told. */
  governed: boolean;
  asked: boolean;
  polite: boolean;
  /** "you never write": somebody states a fact. */
  told: boolean;
  /** A subject of its own came first: "manda" tells, it does not order. */
  subject: boolean;
}

const NOTHING_HEARD: Heard = {
  negated: false, stopped: false, governed: false, asked: false, polite: false, told: false, subject: false,
};

interface Place {
  token: Token;
  before: Token | undefined;
  /** Concept of the next word. */
  next: string;
  /** The next words of the same clause. */
  ahead: readonly Token[];
  /** The last words, whatever the clause. */
  behind: readonly Token[];
  heard: Heard;
  lex: Lexicon;
}

const has = (tokens: readonly Token[], codes: RegExp): boolean => tokens.some((t) => codes.test(t.code));

/** A word with two meanings takes the one its neighbours call for. */
function disambiguate({ token, before, next, ahead, behind, heard, lex }: Place): string {
  const { code, word } = token;
  const mine = /[pA]/.test(before?.code ?? "") || /^(?:mi|我)$/.test(before?.word ?? "") || /^[此该这]/.test(word);
  if (word === "off") return !has(behind, /E/) && has(ahead, /[Tm]/) ? "L" : " ";
  if (word === "mi" && /^[UKMT3uEfd=mBV]$/.test(next)) return "p";
  switch (code) {
    case "Z":
      // "No contact", "no text" name a thing; "do not contact" asks.
      if (before?.word === "no") return word === "contact" ? "K" : "M";
      if (/^[P3Ap]$/.test(next) || /^[Nq]/.test(before?.code ?? "") || /^(?:to|you)$/.test(before?.word ?? "")) return "z";
      return word !== "contact" ? "M" : mine ? "U" : "K";
    case "G":
      if (heard.stopped && ahead.every((t) => /[ A+]/.test(t.code))) return "r";
      return has(ahead, /[MOl]/) ? "r" : " ";
    case "%":
      if (!ahead.some((t) => /^(?:off|out)$/.test(t.word))) return "u";
      return word === "get me" ? "EP" : "E";
    case "f": return mine ? "U" : heard.stopped ? "D" : "u";
    case "=": return has(ahead, /[Tm]/) ? "U" : "u";
    case "U": return mine || /m(?:i|in)?$/.test(word) ? "U" : "D";
    case "w": case "Nw": return NEED.test(word) && has(ahead, /[kb]/) ? "u" : code;
    // "There is no need to send it" / "no need to send me anything any more".
    case "N?": return has(ahead, /[Mzak]/) && has(ahead, /[+]/) ? "N" : "u";
    case "-": return !MOST.test(word) || has([...behind, ...ahead], /M/) ? "-" : "u";
    // "Sent without a message" is no refusal; "without messages, please" is.
    case "X": return WITHOUT.test(word) && before && !BREAK.test(before.code) ? "u" : "X";
    case "NW": return word === "refuse" && /^(?:a|ont|est)$/.test(before?.word ?? "") ? "u" : code;
    case "O": return !word.endsWith("s") && THE_ONE.test(before?.word ?? "") ? "u" : "O";
    case "N": return word === "不要" && before?.word === "我" ? "NW" : "N";
    case "K": return mine && before?.code !== "A" ? "U" : "K";
    case "M": return word === "信息" && before?.code === "p" ? "U" : "M";
    case "l": return word === "电话" && has([...behind, ...ahead], /E/) ? "U" : "l";
    case "?i": case "?r": return heard.governed ? code.slice(1) : "u";
    case "在": return has(ahead, /T/) ? "I" : " ";
    // "Cancel my registration" may be ours; "... to the course" is not.
    case "*B": return has(ahead, /[MTm]/) || ahead.every((t) => /^[ A+]$/.test(t.code)) ? "B" : "u";
    case "*a": return heard.stopped || /[NP]/.test((before?.code ?? "") + next) ? "a" : "u";
    case "*s": case "*k": case "*S": return heard.subject ? "u" : code.slice(1);
    case "x": return has([...behind, ...ahead], /V/) ? "x" : /^revo.+r$/.test(word) ? "j" : "E";
    // "Remove", "cancel" and "retirar" take a consent back when that is what they act on.
    case "E": case "C": {
      const object = (lex.headFinal ? [...behind].reverse() : ahead).find((t) => !/^[ pPA]$/.test(t.code));
      const mine = has(ahead, /p/) && ahead.every((t) => /^[ pV]$/.test(t.code));
      return object?.code === "V" && (mine || wasGiven([...behind, ...ahead])) ? "x" : code;
    }
    case "¿": return heard.polite ? "q" : "H";
    case "~": return heard.negated ? " " : "N";
    case "^": return heard.negated ? "+" : "Y";
    case "#": return ahead[0]?.code === "v" ? "v" : "u";
    case "!": return word === "mas" && before && !BREAK.test(before.code) && /^[MrO/]/.test(next) ? "+" : "!";
    // "How do I delete ...": the first person of a verb known by its infinitive.
    case "u": return (heard.asked && lex.glued && word.endsWith("o") && lex.codes.get(`${word.slice(0, -1)}ar`)) || "u";
    default: return code;
  }
}

/** "There is no need to call" answers an offer; "no need to write me any more" does not. */
const NEED = /need|precis|falta|necesari|peine|besoin|gerek/;
/** "At most": a limit when it counts messages, a quantity otherwise. */
const MOST = /max|most|no more|sumo|au plus|en (?:fazla|cok)|多$/;
/** "I do not want the offer" refuses one offer. */
const THE_ONE = /^(?:a|o|el|la|the|your|this|that|l|cette|votre|essa|esta|esa|sua|su|tu|vossa)$/;
const WITHOUT = /^(?:sem|sin|sans)$/;
const CONSENT = /^(?:consent|accord|onay|riza|muvafakat|同意|授权)/;
const GAVE = /(?:^| )(?:dei|di|dado|gave|donnee?|verdigim)$/;
const gave = (tokens: readonly Token[]): boolean => tokens.some((t) => GAVE.test(t.word));
/** A consent, or an authorisation the speaker gave. */
const wasGiven = (tokens: readonly Token[]): boolean => gave(tokens) || tokens.some((t) => t.code === "V" && CONSENT.test(t.word));
/** "Retirar a autorização" also collects a document; "iznimi iptal", a day off; "取消授权", an app. */
const meansAnotherThing = (verb: string, tokens: readonly Token[]): boolean =>
  verb.startsWith("retir") ? !wasGiven(tokens) : /^(?:iptal|取消)/.test(verb) && !gave(tokens) && !has(tokens, /p/);
const TELLS = /(?:ing|ed|ndo|ad[oa]s?)$/;

/** A verb of ours is a request only when it is ordered or wished for; told as a fact it is conversation. */
function asRequested(code: string, { token, before, ahead, behind, heard, lex }: Place): string {
  const { word } = token;
  const passive = /^(?:be|being)$/.test(before?.word ?? "");
  if (/^[sizakr]$/.test(code)) {
    // Chinese refuses in the first person: 我不接收 is "I do not accept".
    if (heard.told && !(code === "r" && lex === CHINESE_LEXICON)) return "u";
    if (!heard.governed && !heard.polite && !passive && (TELLS.test(word) || (code === "r" && lex.bareInfinitive && before?.word !== "to" && behind.at(-2)?.word !== "to"))) return "u";
    // "Do not call me now, I am in a meeting" is about this minute.
    const around = [...behind.slice(-3), ...ahead.slice(0, 3)];
    if (code === "k" && heard.negated && !heard.stopped && around.some((t) => NOW.has(t.word)) && !has(around, /[+]/)) return "u";
  }
  // "I deleted your number by mistake" tells what the speaker did.
  if (code === "E" && /^(?:deleted|removed|erased|blocked)$/.test(word) && /^(?:i|ve|have|we)$/.test(before?.word ?? "")) return "u";
  // "I want to stop sending ...": the speaker is the one who sends.
  if (code === "S" && /(?:r|r de|stop)$/.test(word)) {
    const wish = behind.filter((t) => !/^(?:to|de|d)$/.test(t.word)).at(-1);
    const verb = ahead.find((t) => t.code !== " ");
    if (wish?.code === "W" && /^[izk]$/.test(verb?.code ?? "") && !ahead.some((t) => /P/.test(t.code) || t.word.endsWith(" me"))) return "j";
  }
  return code;
}

const SUBJECT = /^(?:i|i m|im|you|u|we|they|yall|guys|vous|tu|ils|elles|on|il|nobody|我|我们)$/;
const ADDRESSED = /^(?:voces?|vcs?|vces|tu)$/;

function hear(heard: Heard, code: string, { token, before, lex }: Place): Heard {
  if (BREAK.test(code)) return NOTHING_HEARD;
  // "Do not keep sending" orders the sending to end; "not receiving any more" tells a fact.
  const goesOn = !heard.told && /^(?:sig|segu|contin|keep)/.test(token.word);
  const governs = goesOn || /[SWVXwxy2]/.test(code);
  const denies = /N/.test(code) && !governs;
  const ordersHaveNoSubject = lex.imperativeFirst || /^不(?:会再)?$/.test(token.word);
  const states = ordersHaveNoSubject && !heard.governed && !heard.polite && SUBJECT.test(before?.word ?? "");
  // "You keep not calling me back" complains about a fact.
  const told = denies && (states || before?.word === "keep");
  return {
    negated: heard.negated || /N/.test(code),
    stopped: heard.stopped || code === "S",
    governed: heard.governed || governs,
    asked: heard.asked || code === "H",
    polite: heard.polite || code === "q",
    told: (heard.told || told) && !governs,
    subject: heard.subject || (!heard.negated && (/[up3bUJj]/.test(code) || ADDRESSED.test(token.word))),
  };
}

/** Words whose concept depends on their neighbours. */
function resolve(tokens: readonly Token[], lex: Lexicon): Token[] {
  let heard = NOTHING_HEARD;
  return tokens.map((token, i) => {
    if (/^[|/?]$/.test(token.code)) {
      heard = NOTHING_HEARD;
      return token;
    }
    const following = tokens.slice(i + 1, i + 1 + NEARBY);
    const end = following.findIndex((t) => BREAK.test(t.code));
    const place: Place = {
      token, heard, lex,
      before: tokens[i - 1],
      next: tokens[i + 1]?.code ?? "/",
      ahead: end === -1 ? following : following.slice(0, end),
      behind: tokens.slice(Math.max(0, i - NEARBY), i),
    };
    const code = asRequested(disambiguate(place), place);
    heard = hear(heard, code, place);
    const known = lex.codes.get(token.word);
    const fact = code === "u" ? known !== undefined && known !== "=" && known !== "f" : token.code === "j" && known === "j";
    return code === token.code && !fact ? token : { ...token, code, fact };
  });
}

const FILLER = /[ A+qvtnR]/g;

/** The concepts that carry the meaning, in head-first order, with the noise taken out. */
function skeleton(codes: readonly string[], headFinal: boolean): string {
  const ordered = headFinal ? [...codes].reverse() : codes;
  return ordered
    .join("")
    .replace(/y/g, "H")
    .replace(/N[ A+]{0,2}[qH]/g, "F")
    .replace(/(N[ P]?W?[ P]{0,2}[+][ P]{0,3})[ak]|[ak](?=[ P]?[+])/g, "$1z")
    .replace(/N[ P]*[+][ +]*M/g, "NWM")
    .replace(/D(?=[ ]?A)/g, "U")
    .replace(FILLER, "")
    .replace(/p/g, "")
    // "The marketing list", "the list of offers".
    .replace(/[MOT]T|T[MO](?![a-zA-OQ-Z])/g, "T")
    .replace(/WY(?=P?[rzaski])|YW/g, "NW")
    // "Neither calls nor messages".
    .replace(/lN?M|MN?l/g, "M")
    .replace(/PP+/g, "P")
    .replace(/[UD]{2,}/g, "U")
    .replace(/P(?=3)/g, "")
    .replace(/NN+/g, "N")
    // On its own it is the whole request; with a topic it reads as "I do not consent to ...".
    .replace(/xP?V(?=P?[a-zA-Z])/g, "NV")
    .replace(/NP(?=W)/g, "N")
    .replace(/1P?S/g, "j");
}

const OBJECTS = "[PMOKUDTc]{0,5}";
const NOT_WANTED = "P?(?:N[WV]|WP?N)";

/** Each one is a complete request; the message must be made of nothing else. */
const REQUESTS: readonly RegExp[] = [
  `${NOT_WANTED}P?(?:[rz]|a(?=P?M))${OBJECTS}`,
  `${NOT_WANTED}(?:P[si]|[si]P|s[MO]|[MO]s)${OBJECTS}`,
  `${NOT_WANTED}P?(?:Ma?|K)${OBJECTS}`,
  `NVP?(?:[KcMO]|U[MO]|[si](?=P?M)|(?<=P)[si])${OBJECTS}`,
  `(?:${NOT_WANTED}P?|NP)IT|NI(?:PT|TP)`,
  `NP?k[si][PMO]${OBJECTS}`,
  `NMa`,
  `P?MP?NW(?=[|]|$)`,
  `SP?IP?T`,
  `P?NP?(?:[zr]|a(?=P?M))${OBJECTS}`,
  `(?:P?N(?:U?P[si]|P?U?[si][PMOU])|PM?N[si]|MN[si])${OBJECTS}`,
  `W?S(?:(?:P?[zark]){1,3}(?:P?[si](?=P?M)|P[si])?|[PU]{1,2}[si]|[si][PMOU]|M|K|[MO][si])${OBJECTS}`,
  `S[zarksiPMO]*(?:P[zarksi]|[zarksi]P|[siO]M|M[si]|z)[zarksiPMO]*`,
  `S[si](?![a-zA-Z])`,
  `W?L[TMB]`,
  `W?(?:PE[TmKM]|P?E(?:P[TmKM]?|U[Tm]?|d[Tm]|mT)|P[Tm]?E|U[Tm]?EP?[Tm]?|d[Tm]E|E[Tm][PU]|[Tm]P?E[PUd]?(?<=[PUd]E?))|WE[Tm]|WP?[Tm]E`,
  `[PW]*[Tm]?Q[PMTODKBU]*`,
  `W[MO]S(?=[|]|$)`,
  `S[MO]W(?=[|]|$)`,
  `NP[zka]N[zkasi]P?`,
  `W?C(?:[sir][MO]|M[sr]?|BT)${OBJECTS}`,
  `[PW]*xP?V(?=[|]|$)`,
].map((source) => new RegExp(source, "y"));

/** May stand next to a request without adding anything to it. */
const HARMLESS = /[|]|[MO](?=[|]|$)|(?:PE|EP)(?=[|]|$)|NaP|NPa(?!M)|PNa(?!M)|Na(?![a-zA-Z])|2r?[MO]?|(?:CB|BC)(?=[a-zA-Z])|N(?![a-zA-Z])|0|NW(?![rsizaMOLSECQx])|W(?=[WPNSLEQC])|X[MO]?|[PA]|M(?=X)|S(?=[|]|$)/y;

/** "No messages" may tell that none arrived; with a "please" it asks. */
const PLEASE = new Set("por favor,please,pls,plz,merci,svp,s il vous plait,gracias,porfa,obrigado,obrigada,thanks,thank you,lutfen,谢谢,请,不要".split(","));
/** A clause that only gives the reason: "not interested", "too many messages", "stop it". */
const SAYS_WHY = /^(?:[NXY][MO]|P?[MO]?N[WV]P?[MO]?|P?N[WV]=?r?[MO]|S|[PMOzsirA]*2[PMOzsirA]*)$/;
const ONE_THING = new Set("foto,fotos,isso,isto,aquilo,eso,esto,this,that,these,those,it,ceci,cela,ca,bunu,sunu,这个,那个".split(","));

/** "Do not send me this": one thing is refused, not every message. */
function pointsAtOneThing(tokens: readonly Token[]): boolean {
  return !has(tokens, /[+]/) && tokens.some((t, i) => ONE_THING.has(t.word) && !has(tokens.slice(i + 1, i + 3), /[MOTKUm]/));
}

function isRequest(tokens: readonly Token[], headFinal: boolean): boolean {
  const codes = tokens.map((t) => t.code);
  const raw = codes.join("");
  const clauses = skeleton(codes, headFinal).replace(/N(?=[|/])/g, "");
  // Each clause stands on its own: "do not call me, write to me" is no request put together.
  const whole = clauses.split(/[|/?]/).filter((clause) => clause !== "").join("|");
  const text = whole.split("|").filter((clause) => !SAYS_WHY.test(clause)).join("|") || whole;
  // "Too many messages, do not send any more": the complaint gives the reason.
  if (text !== whole && /^N[si]$/.test(text) && raw.includes("+")) return true;
  if (/(?:^|[|])S(?:[|]|$)/.test(whole) && /(?:2|X)[^|]*M|M[^|]*(?:2|X)/.test(whole) && text === whole) return true;
  if (/^(?:NM|XM|MN|YM)U?$/.test(text)) return tokens.some((t) => PLEASE.has(t.word));
  let at = 0;
  let found = false;
  let onlyRefusals = true;
  while (at < text.length) {
    let size = 0;
    for (const request of REQUESTS) {
      request.lastIndex = at;
      size = Math.max(size, request.exec(text)?.[0].length ?? 0);
    }
    if (size > 0) {
      found = true;
      if (/[SLEQCx]/.test(text.slice(at, at + size))) onlyRefusals = false;
    } else {
      HARMLESS.lastIndex = at;
      size = HARMLESS.exec(text)?.[0].length ?? 0;
      if (size === 0) return false;
    }
    at += size;
  }
  if (!found || asksToStay(raw)) return false;
  // "Can these messages be cancelled?" asks how, not for it to be done.
  if (/[Cx]/.test(text) && raw.includes("?")) return false;
  if (/x/.test(text) && tokens.some((t) => t.code === "x" && meansAnotherThing(t.word, tokens))) return false;
  // "Do not write to me every day" may be about how often.
  if (raw.includes("R") && !/[SLEQC]/.test(raw)) return false;
  // "Not today", "you do not write?" and "do not send me this" say less than "stop" does.
  if (onlyRefusals && (raw.includes("n") || /^[^q]*[?]/.test(raw.replace(/^[ |/]*[?]/, "")) || pointsAtOneThing(tokens))) return false;
  // "Before" and "times" only make sense next to "stop" or "I already asked".
  return !raw.includes("v") || /[Sx]/.test(text) || /t|v[ ]?v/.test(raw);
}

/**
 * "Do not take me off the list", "I never asked to leave": the negation governs the way out. A
 * "no more" in between ends its own sentence ("não quero mais parem").
 */
function asksToStay(raw: string): boolean {
  return /N[ APWVpqtw]*[SLEQCx]/.test(raw) || /[SLEQC][ APpq]*NW/.test(raw);
}

/** Up to `n` other words between the two, but not a thing we sell, another list or a verb of its own. */
const near = (n: number): string => `[^/?|!bhj]{0,${n}}`;

const DOUBTS: readonly RegExp[] = [
  // the refusal, stop or exit and its topic in one clause, whatever stands between them
  new RegExp(`N[WVw]${near(5)}(?:[MTKcza]|P[si])(?!${near(1)}[bh])`),
  new RegExp(`M${near(2)}N[WVw]`),
  new RegExp(`S${near(3)}(?:[MKza]|P[si])(?!${near(1)}[bh])`),
  new RegExp(`E${near(4)}[TUcd](?!${near(1)}[bh])`),
  new RegExp(`[TUc]${near(3)}E(?!${near(1)}[bh])`),
  new RegExp(`L${near(3)}T(?!${near(1)}[bh])`),
  new RegExp(`[X2]${near(3)}M(?!${near(1)}[bh])`),
  /N[WVw]?O(?=[|/?!]|$)|(?:PE|EP)(?=[|/?!]|$)/,
  // a refused contact: "do not write to me at work", "she does not want to be contacted"
  /N[WVw]?[P3]?[za]/,
  /N[WVw]?[P3][si](?![P3]?u?b)/,
  /N[WVw]?[si][P3](?!b)/,
  /N[Vw]?[si]u?[MOKUD]/,
  /NWsu?[MOKUD]/,
  /N[UD][si]/,
  /M[P3]?N[si]/,
  /N[WVw]?(?:[P3]k|ku{0,2}[P3])|Nwk/,
  /(?:N[WVw]?|X|2|Y)[P3]?r(?![P3]?[bl])/,
  /N[WVw][P3]?r[P3]?l(?!\|)/,
  /(?:N[WVw]|X|2|Y)[P3]?u?u?M/,
  /N[P3]?M(?!b)|[X2][MO]|Mu?[X2](?=[|/?!]|$)|M[|]?N(?=[|/?]|$)/,
  /Nu?VP?[KcMOUDzrsi]|N[Ww]K|N[Ww][Ij]?T(?![hbu])/,
  // stop
  /S[P3]?[zark](?!b)/,
  /S[P3][si](?![P3]?b)|S[si][P3](?!b)/,
  /S[si](?:u?[MOKUD]|(?=[|/?!]|$))/,
  /Su?[MOK]/,
  /M[P3]?[si]?S/,
  // leave, remove, unsubscribe, cancel
  /L(?:u?[TmU]|M)(?!h)/,
  /E[P3]?[uo]{0,2}[UDKcd](?![hb])/,
  /E[P3]?u{0,2}[P3]?u{0,2}[Tm](?![hbu])/,
  /(?:PE|EP)[Tm](?!h)/,
  /[UDKcd][Tm]?E|[Tm][P3]?E|(?:^|[^N])0/,
  /Q/,
  /C[P3]?[sir]?u?[MO]|C[sr](?=[|/?!]|$)|[CS][^/?|]{0,2}B|B[CS]/,
  // threats, frequency, limits
  /J[^/?]{0,40}[MszairkUD]|[Mszairk][^/?]{0,40}J/,
  /EPM|PEM|-[^/?|]{0,3}[MO]|[siz]P?M[^/?|]?o|o[^/?|]{0,8}[siz]P?M/,
  /-u?[MOsiz]|[siz][P3]?u?-|[siz][P3]?oM|M[^/?|]{0,3}-|Mu?bo|oMu?b|z[P3]?o|[sik][P3]?o@/,
  /oW?[P3]?[szr]|oW[P3]?M/,
  /e[SLQC]|[SLQC]e/,
];
/** Chinese puts the time and the place between the refusal and the verb. */
const CHINESE_DOUBT = /N[WVw]?[P3]?[Iu]{1,3}[P3]?(?:[zak]|s[PM3])/;
const ASKED_TO_LEAVE = /t[^/?]{0,8}[SLQE]|[SLQE][^/?]{0,4}t/;
const ANY_TOPIC = /[MszarT]/;
/** "Do not send any more", with nothing said about what. */
const SEND_NO_MORE = /N[ PA]*(?:[+][ PA+]*[si]|[si][ PA]*[+])[ PA+]*(?=[|/?!]|$)/;
/** A consent taken back, whatever it was for. */
const CONSENT_WITHDRAWN = /x[^|/?bh]{0,5}V|V[^|/?bh]{0,3}x/;
const CONSENT_KEPT = /N[ APWpqt1]*x/;
/** "As I said, I want nothing from you." */
const SAID_BEFORE = /t[ |PA]*N[ PA]*W[ PA+]*$/;
const CHINESE_SEND_NO_MORE = /^[^1n]*N[ PA+]*s[ ]*$/;
const WHY_KEEP = /y[^/?uN]{0,8}(?:[+R][^/?uN]{0,4}[sizakM]|[sizakM][^/?uN]{0,5}[+R])/;
/** A clause that is only the stop word, unless a label announces it or the next word denies it. */
const ONLY_STOP = /(?:^|[^:][|/;])[ Pt]*S[ PA+]*(?=[|/!;]|$)(?![|/;][ ]*N[ ]*(?:[SLEjub]|[|/;!]|$))/;
const NAME_THEN_STOP = /^u{1,3}[:;]+S/;

/** Many messages, or advertising as such: "a mensagem" may be the one that just arrived. */
const MESSAGES = /[^s]s$|ler|lar|^(?:publici|propagand|pub$|spam|advertising|marketing|reklam)|广告|推广|推销/;
const YOURS = /你们的|你的|这些|这种|贵公司/;

interface Clause {
  codes: string;
  /** Told, sold or conditional: conversation. */
  calm: boolean;
  /** A word nobody knows: it may be the refusal. */
  strange: boolean;
  messages: boolean;
  /** 把我: something is done to me. */
  handled: boolean;
}

const EMPTY: Clause = { codes: "", calm: false, strange: false, messages: false, handled: false };

/**
 * The widest net, clause by clause. A refusal and its topic are enough whatever stands between
 * them; and so is the topic alone when the verb is unknown and the speaker is part of it ("these
 * messages annoy me", "who put me on this list?"). A fact, a sale or a condition calms it down.
 */
function refusesTheTopic(tokens: readonly Token[], chinese: boolean): boolean {
  const redirected = has(tokens, />/);
  const asked = has(tokens, /[?]/);
  let clause = EMPTY;
  let before = "";
  for (const { word, code, fact } of [...tokens, { word: "", code: "/", fact: false }]) {
    if (/[|/?!]/.test(code)) {
      if (catches(clause, chinese, asked)) return true;
      clause = EMPTY;
    } else {
      clause = {
        codes: clause.codes + (code === " " ? "" : code),
        calm: clause.calm || fact === true || /[bh1Fole]/.test(code) || (redirected && /[3@]/.test(code)),
        strange: clause.strange || (!fact && /[uj]/.test(code)),
        messages: clause.messages || (/M/.test(code) && (chinese ? YOURS.test(before) : MESSAGES.test(word))),
        handled: clause.handled || (before === "把" && code === "P"),
      };
    }
    before = word;
  }
  return false;
}

function catches({ codes, calm, strange, messages, handled }: Clause, chinese: boolean, asked: boolean): boolean {
  // "I want to stop receiving ...", whatever it is.
  if (/W/.test(codes) && /S/.test(codes) && /r/.test(codes)) return true;
  if (calm) return false;
  if (/S/.test(codes) && (/[MzaKTr]/.test(codes) || (/S[^N]*P/.test(codes) && !/N/.test(codes) && !asked))) return true;
  if (/M/.test(codes) && (/[CL]/.test(codes) || (/E/.test(codes) && messages))) return true;
  if (/T/.test(codes) && (chinese ? handled : /P/.test(codes)) && !/[sir]/.test(codes) && (!/I/.test(codes) || /[NHu]/.test(codes))) return true;
  if (/H/.test(codes)) return false;
  if (/[NX2]/.test(codes) && (/[Mza]|P[sik]|[sik]P|K.*[PW]|[PW].*K/.test(codes) || (/O/.test(codes) && /[+X2]/.test(codes)))) return true;
  return messages && strange && !asked && /[PW+N]/.test(codes) && !/[sizkq]/.test(codes);
}

const PLURAL_THIS = /^(?:these|those|ess[ae]s|est[ae]s|estos|esos|bunlar[iı]?|这些)$/;

function isDoubt(tokens: readonly Token[], headFinal: boolean, chinese: boolean): boolean {
  const codes = tokens.map((t) => t.code);
  if (/^N[si]$/.test(skeleton(codes, headFinal)) && !/[nAR]/.test(codes.join(""))) return true;
  if (/NW/.test(codes.join("")) && /N[si](?=[|/]|$)/.test(skeleton(codes, headFinal))) return true;
  // "No more of these", "get out of my WhatsApp".
  if (/^[ ]*N[ ]*W[ A+]*$/.test(codes.join("")) && codes.includes("+") && tokens.some((t) => PLURAL_THIS.test(t.word))) return true;
  if (/L[ ]*p[ ]*(?=[|/?!]|$)/.test(codes.join(""))) return true;
  if (/^P?W?[LS]$|^E$/.test(skeleton(codes, headFinal)) && !(codes.includes("q") && codes.includes("E"))) return true;
  const lines = tokens.map((t) => (t.word === ":" ? ":" : t.word === "\n" ? ";" : t.code)).join("");
  if (ONLY_STOP.test(lines) && !NAME_THEN_STOP.test(lines)) return true;
  if (refusesTheTopic(tokens, chinese)) return true;
  let start = 0;
  for (let i = 0; i <= codes.length; i += 1) {
    if (i < codes.length && !/[/?]/.test(codes[i]!)) continue;
    const sentence = codes.slice(start, i);
    const bones = skeleton(sentence, headFinal).replace(/H/g, "");
    // "Do not contact my husband, talk to me": the person stays, only the route changes.
    const redirected = /[3@l]/.test(bones) && />/.test(bones) && !/[MP]/.test(bones);
    if (!redirected && DOUBTS.some((doubt) => doubt.test(bones))) return true;
    if (chinese && CHINESE_DOUBT.test(bones)) return true;
    const raw = sentence.join("");
    if (ASKED_TO_LEAVE.test(raw) && ANY_TOPIC.test(bones)) return true;
    if (/N[ ]*R/.test(raw) && /[MOszi]/.test(bones)) return true;
    if (/(?:P[ ]*E|E[ ]*P)[ ]*A/.test(raw) && !/[bh]/.test(raw)) return true;
    if (SAID_BEFORE.test(raw)) return true;
    if ((CONSENT_WITHDRAWN.test(raw) && !CONSENT_KEPT.test(raw)) || SEND_NO_MORE.test(raw) || WHY_KEEP.test(raw) || (chinese && CHINESE_SEND_NO_MORE.test(raw))) return true;
    start = i + 1;
  }
  return false;
}

function readWith(text: string, lex: Lexicon): Reading {
  const tokens = resolve(tokenize(text, lex), lex);
  const codes = tokens.map((t) => t.code);
  return {
    tokens,
    unknown: codes.filter((c) => /[uj]/.test(c)).length,
    request: isRequest(tokens, lex.headFinal),
    doubt: isDoubt(tokens, lex.headFinal, lex === CHINESE_LEXICON),
  };
}

/** The readings that fit the message best: the language is never told, it is measured. */
export function read(text: string): readonly Reading[] {
  if (HAN.test(text)) return [readWith(text, CHINESE_LEXICON)];
  const readings = LEXICONS.map((lex) => readWith(text, lex));
  const best = Math.min(...readings.map((r) => r.unknown));
  return readings.filter((r) => r.unknown <= best);
}

/** The whole message is one keyword of the channel, courtesy aside. */
export function keyword(reading: Reading): "exit" | "doubt" | null {
  const alone = (noise: RegExp): string => {
    const [word = "", ...others] = new Set(reading.tokens.filter((t) => !noise.test(t.code)).map((t) => t.word));
    return others.length === 0 ? word : "";
  };
  const word = alone(/[ |/?]/);
  // "And if I remove?" asks about the word.
  if (reading.tokens.some((t) => t.code === "?") && EXIT_ALONE.has(word)) return "doubt";
  if (EXIT_ALONE.has(word) || EXIT_ALONE.has(word.replace(/(.)\1/g, "$1"))) return "exit";
  return DOUBTFUL_ALONE.has(alone(/[ A+|/?]/)) ? "doubt" : null;
}

/** Verbs that ask for the request itself. */
const ASKS = /^(?:ped|pec|pid|solicit|exij|agradec|ask|demand)/;

/** Where a request found by its wording sits in the prepared text. */
export interface Span {
  start: number;
  end: number;
}

/**
 * A request found by its wording, inside a message that says something else: a question, a
 * third party, a limit, a contrast, the opposite. Such a request goes to a person.
 */
export function hasAnotherSense(reading: Reading, { start, end }: Span): boolean {
  const codes = (tokens: readonly Token[]) => tokens.map((t) => t.code).join("");
  const before = codes(reading.tokens.filter((t) => t.end <= start));
  const inside = reading.tokens.filter((t) => t.end > start && t.end <= end);
  const after = codes(reading.tokens.filter((t) => t.end > end));
  const all = codes(reading.tokens);
  const sentence = before.slice(before.search(/[^/?]*$/));
  const clause = sentence.slice(sentence.search(/[^|]*$/));
  const tail = /^[^|/?]*/.exec(after)![0].replace(/N[ P]*[ksz]/g, "");
  const asks = reading.tokens.filter((t) => !ASKS.test(t.word));
  const wants = codes(asks).replace(FILLER, "").replace(/NW/g, "");
  return (
    all.includes("?") ||
    /[Hy]/.test(clause) ||
    /3[^|/?]{0,4}[wg]|[pP][ ]*u[^|/?]{0,2}[wg]/.test(sentence) ||
    /1[ P]*$/.test(clause) ||
    (/N[ A+qPVwt]*W?[ PqA]*$/.test(clause) && /^[ P]*[SLEQ]/.test(codes(inside))) ||
    (/^nao para/.test(inside[0]?.word ?? "") && codes(inside).includes("r")) ||
    /[3j]/.test(codes(inside)) ||
    /[ubh3njkolJ@-]/.test(tail) ||
    /[obh!3@>-]/.test(after) ||
    // "I left by mistake, put me back".
    /^[^N]*I/.test(after) ||
    /W[^SLEQCNPrsiza|/]/.test(wants)
  );
}
