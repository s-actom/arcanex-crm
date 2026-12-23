/**
 * The kit applies `baseline.sql` in ONE transaction and commits only after checking the
 * result, so a cut halfway leaves the database as it was. A statement that ends the
 * transaction, or refuses to run inside one, breaks that for every installation.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const TOKENS =
  /--[^\n]*|\/\*[\s\S]*?\*\/|\b[eE]'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/g;

const FORBIDDEN: RegExp[] = [
  /^(begin|commit|end|rollback|abort|savepoint|release|prepare transaction|start transaction)\b/,
  /^(vacuum|alter system|(create|drop) (database|tablespace|subscription))\b/,
  /^(create|drop|reindex)\b.*\bconcurrently\b/,
  /^alter type .* add value\b/, // the new value cannot be used before the commit
  /^\\(c|connect|i|ir|include|include_relative|q|quit|set|unset)\b/,
];

/** Statements that do not fit a transaction, each with its line. */
function whatDoesNotFit(sql: string): string[] {
  const found: string[] = [];
  const blank = (text: string) => text.replace(/[^\n]/g, " ");
  // A DO block runs in the caller's transaction, so it may not end it either.
  const top = sql.replace(TOKENS, (token, _tag, at: number) => {
    if (token.startsWith("$") && /\bdo\s*(language\s+plpgsql\s*)?$/i.test(sql.slice(Math.max(0, at - 40), at))) {
      const body = token.slice(token.indexOf("$", 1) + 1).replace(TOKENS, blank);
      for (const m of body.matchAll(/(?:^|;|\bthen\b|\bbegin\b|\bloop\b)\s*(commit|rollback)\b/gi)) {
        const before = token.slice(0, token.indexOf("$", 1) + 1 + m.index + m[0].length - m[1]!.length);
        found.push(`${(sql.slice(0, at) + before).split("\n").length}: ${m[1]!.toLowerCase()} inside a DO block`);
      }
    }
    return blank(token);
  });
  for (const m of top.matchAll(/\\[^\n]*|[^;\s][^;]*/g)) {
    const text = m[0].trim().replace(/\s+/g, " ").toLowerCase();
    if (FORBIDDEN.some((rule) => rule.test(text))) {
      found.push(`${top.slice(0, m.index).split("\n").length}: ${text.slice(0, 80)}`);
    }
  }
  return found;
}

describe("baseline.sql fits one transaction", () => {
  it.each([
    ["commit;", "commit"],
    ["select 1;\n\\restrict x\nBEGIN;\nselect 2;", "3: begin"],
    ["create index concurrently x on t (a);", "create index concurrently"],
    ["VACUUM analyze t;", "vacuum"],
    ["alter type mood add value 'new';", "alter type"],
    ["do $$\nbegin\n  perform 1;\n  commit;\nend $$;", "4: commit inside a DO block"],
  ])("refuses %j", (sql, expected) => {
    expect(whatDoesNotFit(sql).join("\n")).toContain(expected);
  });

  it("does not mistake text for a statement", () => {
    const harmless = [
      "-- commit;",
      "/* begin; */ select 'commit; vacuum;';",
      "create function f() returns void language plpgsql as $$ begin perform 1; end $$;",
      "do $x$ begin perform 1; -- commit;\nend $x$;",
    ].join("\n");
    expect(whatDoesNotFit(harmless)).toEqual([]);
  });

  it("holds for the whole file", () => {
    const baseline = readFileSync(join(process.cwd(), "supabase/baseline.sql"), "utf8");
    expect(baseline.length).toBeGreaterThan(1_000_000);
    expect(whatDoesNotFit(baseline)).toEqual([]);
  });
});
