/**
 * The self-host kit requires, after every install and update, each rule whose last statement written in the
 * baseline is a `create policy`, and undoes the whole update when one is missing. A rule written by name and
 * dropped only inside a loop (`drop policy %I`) is that case.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

describe("the rules the kit requires", () => {
  it("all exist after applying the baseline", () => {
    const exigidas = execFileSync(
      "bash",
      ["-c", "source selfhost-kit/_common.sh >/dev/null 2>&1; politicas_do_baseline supabase/baseline.sql"],
      { encoding: "utf8" },
    ).trim().split("\n");
    const lista = exigidas.map((r) => `('${r.replace("|", "','")}')`).join(",");
    // The same question the kit asks: a table of a module that is not installed requires nothing.
    const faltam = sql(`select nome || '|' || tabela from (values ${lista}) p(nome, tabela)
      where to_regclass('public.' || tabela) is not null and not exists
        (select 1 from pg_policy x where x.polrelid = to_regclass('public.' || tabela) and x.polname = nome);`);
    expect(exigidas.length).toBeGreaterThan(100);
    expect(faltam).toBe("");
  });
});
