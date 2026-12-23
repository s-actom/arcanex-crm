/**
 * Turns a customer message into a string of word classes, one string per language.
 *
 * The recognisers of a request for a person and of a legal threat do not look for sentences.
 * Each word becomes one letter ("want", "contact verb", "person"...), and the rules are short
 * patterns over those letters. A sentence nobody wrote down matches when its structure does.
 *
 * Cost is linear: one pass splits the words, one lookup classifies each of them, and every
 * pattern has a bounded length. Nothing is truncated.
 */

/** Class of a word the language does not know. */
export const UNKNOWN = "x";
/** End of a sentence, end of a question, and a comma. */
export const STOP = "|";
export const QUESTION = "?";
export const COMMA = ",";
/** " - " ends what came before, and what follows is not the start of a sentence. */
export const DASH = "-";

/** Lower case, no accents, one kind of apostrophe, one space, and no "pessoaaaa". */
export function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .replace(/[\u2018\u2019\u02bc\u00b4`]/gu, "'")
    .replace(/\u0131/gu, "i")
    .replace(/([a-z])\1{2,}/gu, "$1")
    .replace(/[^\S\n]+/gu, " ")
    .replace(/ ?\n[ \n]*/gu, "\n");
}

const BREAKS: ReadonlySet<string> = new Set([STOP, QUESTION, COMMA, DASH]);
export const isBreak = (word: Word) => BREAKS.has(word.text);

export interface Word {
  readonly text: string;
  /** Position in the normalised message. */
  readonly start: number;
}

const WORD_OR_BREAK = /[a-z0-9\u00df-\u02af]+(?:'[a-z]+)*|\?+|[.!;:\n\u2026\u00a1\u00bf]+| [-\u2013\u2014|/] |[,()"\u00ab\u00bb\u201c\u201d]+/gu;
/** French and Italian-like elisions are two words: "j'aimerais", "d'un", "qu'un". */
const ELISION = /^(?:[jldnmsct]|qu|jusqu|lorsqu|puisqu)'/u;

export function splitWords(normalized: string): Word[] {
  const words: Word[] = [];
  for (const match of normalized.matchAll(WORD_OR_BREAK)) {
    const text = match[0];
    const start = match.index;
    const first = text.charCodeAt(0);
    const isWord = (first >= 97 && first <= 122) || (first >= 48 && first <= 57) || first >= 0xdf && first <= 0x2af;
    if (!isWord) {
      const mark = text.includes("?") ? QUESTION : /^ [-\u2013\u2014]/u.test(text) ? DASH : /^[,()"\u00ab\u00bb\u201c\u201d]/u.test(text) ? COMMA : STOP;
      words.push({ text: mark, start });
      continue;
    }
    const elided = text.includes("'") ? ELISION.exec(text)?.[0] : undefined;
    if (elided === undefined) {
      words.push({ text, start });
    } else {
      words.push({ text: elided.slice(0, -1), start }, { text: text.slice(elided.length), start: start + elided.length });
    }
  }
  return words;
}

/** Word class (one letter) to its words, separated by spaces; `_` joins an expression. */
export type Lexicon = Readonly<Record<string, string>>;

interface Expression {
  readonly rest: readonly string[];
  readonly language: number;
  readonly letter: string;
}

interface Entry {
  /** One letter per language; `UNKNOWN` where the language does not have the word. */
  readonly letters: string[];
  readonly expressions: Expression[];
  /** Per language, whether the word can put an anchor in the message. */
  readonly anchors: boolean[];
}

export interface TaggedMessage {
  /** The classes, one character per word or expression. */
  readonly tags: string;
  /** Index of the first word behind each character of `tags`. */
  readonly wordAt: readonly number[];
}

/** Classes of the message per language, or null for a language with none of `anchors` in it. */
export type Tagger = (words: readonly Word[]) => (TaggedMessage | null)[];

const SLIP_MIN_LENGTH = 4;
const SLIP_MAX_LENGTH = 16;

const wordsOf = (list: string) => list.split(/\s+/u).filter(Boolean);
const withoutLetter = (word: string, at: number) => word.slice(0, at) + word.slice(at + 1);

/** Same word give or take one letter missing, extra, wrong or swapped with its neighbour. */
function isOneSlipAway(a: string, b: string): boolean {
  let start = 0;
  while (start < a.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const left = a.slice(start, a.length - end);
  const right = b.slice(start, b.length - end);
  if (left.length <= 1 && right.length <= 1) return true;
  return left.length === 2 && right.length === 2 && left[0] === right[1] && left[1] === right[0];
}

const NONE: readonly string[] = [];

/** Finds the known word behind a typing slip. First letters are rarely mistyped, so they must agree. */
export class SlipFinder {
  private readonly shortened = new Map<string, string[]>();

  constructor(known: Iterable<string>, private readonly realWords: ReadonlySet<string>) {
    for (const word of known) {
      this.add(word, word);
      for (let at = 1; at < word.length; at += 1) this.add(withoutLetter(word, at), word);
    }
  }

  private add(key: string, word: string): void {
    const words = this.shortened.get(key);
    if (words === undefined) this.shortened.set(key, [word]);
    else if (!words.includes(word)) words.push(word);
  }

  /** Every known word one slip away: "alguen" is as near to "alguem" as to "alguien". */
  find(word: string): readonly string[] {
    if (word.length < SLIP_MIN_LENGTH || word.length > SLIP_MAX_LENGTH || this.realWords.has(word)) return NONE;
    let found = this.shortened.get(word);
    for (let at = 1; at < word.length; at += 1) {
      const near = this.shortened.get(withoutLetter(word, at))?.filter((known) => isOneSlipAway(word, known));
      if (near !== undefined && near.length > 0) found = found === undefined ? near : [...found, ...near];
    }
    return found ?? NONE;
  }
}

export interface TaggerOptions {
  /** Words of the lexicons that are also recognised with one typing slip. */
  readonly forgiven: string;
  /** Classes without which a language has nothing to say about the message. */
  readonly anchors: string;
  /** Ordinary words one letter away from a forgiven one ("personal", "falhar"). */
  readonly realWords: string;
}

/** "keria" is "queria", "kisiera" is "quisiera", "akalmar" is "acalmar". */
const withoutK = (word: string) => word.replace(/k(?=[ei])/gu, "qu").replace(/k/gu, "c");

export function createTagger(lexicons: readonly Lexicon[], options: TaggerOptions): Tagger {
  const entries = new Map<string, Entry>();
  const entryOf = (word: string): Entry => {
    const known = entries.get(word);
    if (known !== undefined) return known;
    const created: Entry = { letters: lexicons.map(() => UNKNOWN), expressions: [], anchors: lexicons.map(() => false) };
    entries.set(word, created);
    return created;
  };
  lexicons.forEach((lexicon, language) => {
    for (const [letter, list] of Object.entries(lexicon)) {
      for (const item of wordsOf(list)) {
        const [first = "", ...rest] = item.split("_");
        if (options.anchors.includes(letter)) entryOf(first).anchors[language] = true;
        if (rest.length === 0) {
          entryOf(first).letters[language] = letter;
        } else {
          entryOf(first).expressions.push({ rest, language, letter });
        }
      }
    }
  });
  for (const entry of entries.values()) entry.expressions.sort((a, b) => b.rest.length - a.rest.length);
  const slips = new SlipFinder(wordsOf(options.forgiven), new Set(wordsOf(options.realWords)));

  const lookUp = (word: string): Entry | undefined => {
    const exact = entries.get(word) ?? (word.includes("k") ? entries.get(withoutK(word)) : undefined);
    if (exact !== undefined) return exact;
    const meant = slips.find(word).flatMap((known) => entries.get(known) ?? []);
    if (meant.length < 2) return meant[0];
    // Each language reads the slip as its own word.
    const own = lexicons.map((_, language) => meant.find((entry) => entry.letters[language] !== UNKNOWN));
    return {
      letters: own.map((entry, language) => entry?.letters[language] ?? UNKNOWN),
      expressions: [],
      anchors: own.map((entry, language) => entry?.anchors[language] ?? false),
    };
  };

  return (words) => {
    const anchored = lexicons.map(() => false);
    const found = words.map(({ text }) => {
      const entry = lookUp(text);
      entry?.anchors.forEach((anchors, language) => (anchored[language] ||= anchors));
      return entry;
    });
    return lexicons.map((_, language) =>
      anchored[language] ? tagOneLanguage(words, found, language, options.anchors) : null,
    );
  };
}

function tagOneLanguage(
  words: readonly Word[],
  found: readonly (Entry | undefined)[],
  language: number,
  anchors: string,
): TaggedMessage | null {
  let tags = "";
  let anchored = false;
  const wordAt: number[] = [];
  for (let at = 0; at < words.length; ) {
    const text = words[at]!.text;
    const entry = found[at];
    let letter = entry?.letters[language] ?? (BREAKS.has(text) ? text : UNKNOWN);
    let length = 1;
    const expression = entry?.expressions.find(
      (e) => e.language === language && e.rest.every((next, i) => words[at + 1 + i]?.text === next),
    );
    if (expression !== undefined) {
      letter = expression.letter;
      length += expression.rest.length;
    }
    anchored ||= anchors.includes(letter);
    tags += letter;
    wordAt.push(at);
    at += length;
  }
  return anchored ? { tags, wordAt } : null;
}
