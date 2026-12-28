import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The baseline is applied statement by statement, not in one transaction. A permissive
 * policy on `storage.objects` must never exist without the restrictive second-factor one
 * beside it, so the restrictive one comes before the first of them.
 */
const sql = readFileSync(join(process.cwd(), "supabase", "baseline.sql"), "utf8").replace(/--.*$/gm, "");

describe("storage second-factor lock", () => {
  it("is in place before the first storage policy of the baseline", () => {
    const lock = sql.search(/create policy mfa_session_proven on storage\.objects\s+as restrictive/i);
    // sonda-do-baseline: primeira-de-proposito — the rule is about which storage policy is created first
    const firstOther = sql.search(/create policy\s+"?(?!mfa_session_proven)[^;]*?on storage\.objects/i);
    expect(lock).toBeGreaterThan(-1);
    expect(firstOther).toBeGreaterThan(-1);
    expect(lock).toBeLessThan(firstOther);
  });
});
