/** The notices written by the update speak every language an organization can choose. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DIR = join(process.cwd(), "supabase/migrations");
const LANGUAGES = ["en", "es", "fr", "nl", "pt", "pt-PT", "tr", "uk", "zh"];
const notices = readdirSync(DIR)
  .filter((f) => /_986[1-5]_/.test(f))
  .flatMap((f) =>
    readFileSync(join(DIR, f), "utf8")
      .split("join (values")
      .slice(1)
      .map((text, i) => [`${f} #${i + 1}`, text] as const),
  );

describe("the notices of the update", () => {
  it("are all found", () => expect(notices).toHaveLength(6));

  it.each(notices)("%s", (_name, text) => {
    const [rows = "", choice = ""] = text.split(" as w(lang");
    expect([...rows.matchAll(/^ {6}\('([\w-]+)', '/gm)].map((m) => m[1]).sort()).toEqual(LANGUAGES);
    const chosen = choice.slice(0, choice.indexOf(" end"));
    for (const language of LANGUAGES) expect(chosen).toContain(`'${language}'`);
  });
});
