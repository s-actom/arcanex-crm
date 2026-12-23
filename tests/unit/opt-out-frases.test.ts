import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ehOptOutProvavel, ehPedidoDeOptOut } from "@/lib/opt-out/deteccao";
import { classificarSemInteresse } from "@/lib/opt-out/sem-interesse";

/**
 * The detector against phrases written before it. Each language has 102 phrases in six
 * groups; the even ones were used to build the rules and the odd ones only to measure them.
 * `second/` to `seventh/` hold 50 to 106 more per language each. Every set was committed before the
 * rules were measured on it; once measured, it is a regression test and the next one is new.
 */
const FIXTURES = join(process.cwd(), "tests/fixtures/opt-out");
const LANGUAGES = ["pt-BR", "pt-PT", "en", "es", "fr", "tr", "zh-CN"] as const;
type Group = "clear" | "partial" | "third_party" | "question" | "ordinary" | "near";
type Outcome = "block" | "doubt" | "none";

const load = <T>(name: string): T => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")) as T;
const outcome = (text: string): Outcome =>
  ehPedidoDeOptOut(text) ? "block" : ehOptOutProvavel(text) ? "doubt" : "none";

const HALVES = [["build", 0], ["held out", 1]] as const;

describe.each(LANGUAGES)("opt-out phrases in %s", (language) => {
  const phrases = load<Record<Group, string[]>>(language);

  describe.each(HALVES)("%s half", (_name, parity) => {
    const half = (group: Group) => phrases[group].filter((_, i) => i % 2 === parity);
    const share = (group: Group, wanted: Outcome[]) =>
      half(group).filter((t) => wanted.includes(outcome(t))).length / half(group).length;

    it("clear requests stop the messages", () => {
      expect(half("clear").filter((t) => outcome(t) === "none")).toEqual([]);
      expect(share("clear", ["block"])).toBeGreaterThanOrEqual(0.8);
    });

    it("ordinary conversation is never silenced", () => {
      expect([...half("ordinary"), ...half("near")].filter((t) => outcome(t) === "block")).toEqual([]);
      expect(share("ordinary", ["doubt"])).toBeLessThanOrEqual(0.1);
      expect(share("near", ["doubt"])).toBeLessThanOrEqual(0.25);
    });

    it("a limit, somebody else or a question never blocks", () => {
      const others = [...half("partial"), ...half("third_party"), ...half("question")];
      expect(others.filter((t) => outcome(t) === "block")).toEqual([]);
    });
  });
});

/** The last two have more threats, lone verbs and "enough messages", which go to a person by design. */
const LEAST_BLOCKED = { second: 0.8, third: 0.8, fourth: 0.8, fifth: 0.8, sixth: 0.7, seventh: 0.6 } as const;
const LATER_SETS = (Object.keys(LEAST_BLOCKED) as (keyof typeof LEAST_BLOCKED)[]).flatMap((set) =>
  LANGUAGES.map((language) => [set, language] as const),
);

describe.each(LATER_SETS)("%s held-out phrases in %s", (set, language) => {
  const phrases = load<Record<"clear" | "limits" | "ordinary" | "near", string[]>>(`${set}/${language}`);
  const count = (group: keyof typeof phrases, wanted: Outcome) =>
    phrases[group].filter((t) => outcome(t) === wanted).length / phrases[group].length;

  it("keeps the same marks", () => {
    expect(count("clear", "none")).toBeLessThanOrEqual(0.02);
    expect(count("clear", "block")).toBeGreaterThanOrEqual(LEAST_BLOCKED[set]);
    expect([...phrases.ordinary, ...phrases.near, ...phrases.limits].filter((t) => outcome(t) === "block")).toEqual([]);
    expect(count("ordinary", "doubt")).toBeLessThanOrEqual(0.1);
    expect(count("near", "doubt")).toBeLessThanOrEqual(0.25);
  });
});

/**
 * Sentences that share their words with a request: facts told ("you never contacted me"),
 * misspelt or decorated requests, and what earlier versions got wrong.
 */
describe("opt-out probes", () => {
  const probes = load<Record<Outcome | "not_blocked", string[]>>("probes");
  it.each(["block", "doubt", "none"] as const)("%s", (expected) => {
    expect(probes[expected].filter((t) => outcome(t) !== expected).map((t) => `${t} => ${outcome(t)}`)).toEqual([]);
  });

  it("asking to stay, to come back, or giving an opinion never blocks", () => {
    expect(probes.not_blocked.filter((t) => outcome(t) === "block")).toEqual([]);
  });
});

describe.each(LANGUAGES)("a consent taken back in %s", (language) => {
  const phrases = load<Record<"block" | "not_blocked", Record<string, string[]>>>("consent");

  it("blocks when the message is that and nothing else", () => {
    expect(phrases.block[language]!.filter((t) => outcome(t) !== "block")).toEqual([]);
  });

  it("does not block another authorisation, a question, or keeping it", () => {
    expect(phrases.not_blocked[language]!.filter((t) => outcome(t) === "block")).toEqual([]);
  });
});

describe("long and hostile messages", () => {
  const SIZE = 100_000;
  const long = (piece: string, size = SIZE) => piece.repeat(Math.ceil(size / piece.length)).slice(0, size);

  /** One word asks to leave when it is the whole message, not inside a long text. */
  const LONE_WORDS = new Set(["Sair", "BAJA", "Salir", "İPTAL", "TD退订"]);

  describe.each(LANGUAGES)("in %s", (language) => {
    const { clear, ordinary } = load<Record<Group, string[]>>(language);
    const talk = `${ordinary.filter((t) => outcome(t) === "none").join(". ")}. `;

    it.each([5_000, SIZE])("finds a request in the middle of %i characters", (size) => {
      const half = long(talk, size / 2);
      const lost = clear.filter((t) => outcome(`${half}. ${t}. ${half}`) === "none");
      expect(lost.filter((t) => !LONE_WORDS.has(t))).toEqual([]);
    });

    it("leaves a long conversation alone", () => {
      expect([5_000, 20_000, SIZE].map((size) => outcome(long(talk, size)))).toEqual(["none", "none", "none"]);
    });
  });

  it("finds a request in the middle of a text without punctuation", () => {
    const half = long("eu fui ao mercado e comprei pão e depois passei na farmácia ", 10_000);
    expect(outcome(`${half} não quero receber mais mensagens ${half}`)).not.toBe("none");
  });

  it.each([
    ["at the start", `Não me mandem mais mensagens. ${long("bla ")}`],
    ["at the end", `${long("bla ")}. Não me mandem mais mensagens`],
  ])("keeps a short request %s", (_where, text) => {
    expect(ehOptOutProvavel(text)).toBe(true);
  });

  it.each([
    ["spaces", `para de mandar${" ".repeat(SIZE)}x`],
    ["line breaks", long("\n \n")],
    ["one letter", long("a")],
    ["refusals", long("nao quero receber ")],
    ["stops", long("stop. ")],
    ["punctuation", long("|,;.?")],
    ["unknown Chinese", long("龘")],
    ["characters that unfold", long("ﷺ")],
    ["conditions", `${long("se eu ")}. não tenho interesse`],
    ["origins", `não tenho interesse ${long("de onde ")}?`],
    ["words nobody knows", Array.from({ length: SIZE / 25 }, (_, i) => `${(i * 7919).toString(26).padStart(6, "x").repeat(4)} `).join("")],
    ["pairs with no space", long("stop|,;.?")],
    ["requests cut by punctuation", Array.from({ length: SIZE / 320 }, (_, i) => `nao x${i} mensagem ${",(".repeat(150)}`).join("")],
  ])("reads 100 000 characters of %s in under 50 ms", (_name, text) => {
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now();
      ehOptOutProvavel(text);
      classificarSemInteresse(text);
      return performance.now() - start;
    });
    expect(Math.min(...times)).toBeLessThan(50);
  });
});
