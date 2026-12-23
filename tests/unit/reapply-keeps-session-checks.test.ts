import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The baseline is applied statement by statement, so an earlier body of a function is
 * live until the final one runs. When the final body checks the session (second factor
 * or ended access), every earlier body without that check may only run when the function
 * is missing (`$so_se_faltar$`), so a re-apply never puts it back.
 */
const sql = readFileSync(join(process.cwd(), "supabase", "baseline.sql"), "utf8").replace(/--.*$/gm, "");

const CHECK = /fn_session_mfa_(?:proven|remember)|fn_session_revoked/gi;

type Definition = { checks: string; guarded: boolean };

function definitions(): Map<string, Definition[]> {
  const found = new Map<string, Definition[]>();
  const header = /create\s+(?:or\s+replace\s+)?function\s+(?:"public"|public)\s*\.\s*"?([a-z_0-9]+)"?\s*\(([^)]*)/gi;
  for (let m = header.exec(sql); m !== null; m = header.exec(sql)) {
    const open = /\$[a-z_]*\$/i.exec(sql.slice(m.index, m.index + 1500));
    if (!open) continue;
    const end = sql.indexOf(open[0], m.index + open.index + open[0].length);
    const name = m[1]!.toLowerCase();
    // The computed fields are overloaded by row type.
    const key = name.startsWith("contato_") ? `${name}(${m[2]!.replace(/["\s]+/g, " ").trim().toLowerCase()})` : name;
    const before = sql.slice(0, m.index);
    const guarded = before.lastIndexOf("do $so_se_faltar$") > before.lastIndexOf("end $so_se_faltar$") ||
      before.lastIndexOf("do $storage_lock$") > before.lastIndexOf("$storage_lock$;");
    const checks = [...new Set(sql.slice(m.index, end).match(CHECK) ?? [])].map((c) => c.toLowerCase()).sort().join();
    found.set(key, [...(found.get(key) ?? []), { checks, guarded }]);
  }
  return found;
}

describe("re-applying the baseline", () => {
  const all = definitions();
  const checked = [...all].filter(([, list]) => list.at(-1)!.checks !== "");

  it("sees the functions it guards", () => {
    expect(checked.length).toBeGreaterThan(15);
  });

  it("never puts back a body without the final session check", () => {
    const exposed = checked.flatMap(([name, list]) => {
      const final = list.at(-1)!.checks;
      return list.slice(0, -1).filter((d) => d.checks !== final && !d.guarded).map(() => name);
    });
    expect(exposed).toEqual([]);
  });
});

describe("re-applying the baseline keeps contacts readable", () => {
  // Row security is on: between a `drop policy` and the `create` that follows, everyone reads nothing.
  it("replaces the contacts read policy in one statement", () => {
    const drops = [...sql.matchAll(/drop policy if exists "?tenant_isolation_contacts_read"?[^;]*;/gi)];
    expect(drops.length).toBeGreaterThan(0);
    for (const drop of drops) {
      const before = sql.slice(0, drop.index);
      expect(before.lastIndexOf("do $contacts_read$")).toBeGreaterThan(before.lastIndexOf("end $contacts_read$"));
    }
  });
});

describe("the update applies the baseline as one transaction", () => {
  it("never commits in the middle of the file", () => {
    expect(sql.match(/^\s*commit\s*;/gim)).toBeNull();
  });
});
