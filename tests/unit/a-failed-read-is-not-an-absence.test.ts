import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * `const { data } = await db.from(...)` drops the error: when the database does not answer,
 * `data` is null and the code below says "not found" about something that exists. Whoever
 * reads that gives up, or creates it again.
 *
 * This fence stops NEW ones. The list holds what was there when it was written; it only gets
 * shorter. After fixing one, or after an upstream update that was read, rewrite it with
 *   UPDATE_READ_ERRORS=1 pnpm exec vitest run tests/unit/a-failed-read-is-not-an-absence.test.ts
 */
const LIST = path.join(__dirname, "a-failed-read-is-not-an-absence.json");
const ABSENCE = /404|not_found|nao_encontrad|não encontrad|não existe|422|409/;

function droppedReads(source: string): number {
  let found = 0;
  for (const m of source.matchAll(/const \{\s*data(?:\s*:\s*(\w+))?\s*,?\s*\}\s*=\s*await\s/g)) {
    const start = m.index + m[0].length;
    const end = source.indexOf(";", start);
    if (!/\.(from|rpc)\(/.test(source.slice(start, end))) continue;
    const answer = new RegExp(`if \\(\\s*!\\s*\\(?${m[1] ?? "data"}\\b[^)]*\\)+\\s*\\{?([^}]{0,300})`).exec(
      source.slice(end, end + 420),
    );
    if (answer && ABSENCE.test(answer[1] ?? "")) found += 1;
  }
  return found;
}

function measure(): Record<string, number> {
  const root = path.resolve(__dirname, "../..");
  const out: Record<string, number> = {};
  for (const folder of ["app/api", "app/actions", "lib", "workers"]) {
    for (const file of readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" }).sort()) {
      if (!/\.tsx?$/.test(file) || file.includes(".test.")) continue;
      const count = droppedReads(readFileSync(path.join(root, folder, file), "utf8"));
      if (count > 0) out[`${folder}/${file}`] = count;
    }
  }
  return out;
}

describe("a read that failed is not an absence", () => {
  it("the instrument sees the defect, and only it", () => {
    const read = (left: string) => `const ${left} = await db.from("x").select("id").maybeSingle();\n`;
    const answer = `if (!row) return fail("not_found", "x", 404);`;
    expect(droppedReads(read("{ data: row }") + answer)).toBe(1);
    expect(droppedReads(read("{ data: row, error }") + `if (error) throw error;\n` + answer)).toBe(0);
    expect(droppedReads(read("{ data: row }") + `if (!row) return [];`)).toBe(0);
  });

  it("no new read answers 'not found' without looking at the error", () => {
    const now = measure();
    if (process.env.UPDATE_READ_ERRORS) writeFileSync(LIST, `${JSON.stringify(now, null, 2)}\n`);
    const known = JSON.parse(readFileSync(LIST, "utf8")) as Record<string, number>;
    const worse = Object.entries(now).filter(([file, count]) => count > (known[file] ?? 0));
    expect(worse, "read `error` too: a failure is a 500 with the request id, not a 404").toEqual([]);
    const better = Object.entries(known).filter(([file, count]) => (now[file] ?? 0) < count);
    expect(better, "fixed: rewrite the list (see the top of this file)").toEqual([]);
  });
});
