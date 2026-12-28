/**
 * The kit applies `supabase/baseline.sql` in one transaction: an error in the function of an optional
 * module, called straight from the file, undoes the whole update and leaves a restore with the CRM
 * off. `fn_reaplicar_modulos_instalados()` suspends the module instead, so any other call must let
 * the error through only when it is the server's and not the module's. A block that reads or changes
 * the table of a module skips one it does not know, and says so.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const MODULE = String.raw`(?<!')(?:public\.)?fn_(?:\w+_provisionar|financeiro_ligar_caixa_a_comanda|financeiro_declarar_secoes_lgpd)\(\)`;
const SERVER = "when deadlock_detected or serialization_failure or lock_not_available or insufficient_resources or io_error then raise;";
const SCHEMA = "when syntax_error_or_access_rule_violation";
const TOKEN = /--[^\n]*|'(?:[^']|'')*'|(\$\w*\$)[\s\S]*?\1|"[^"]*"|;|[^-'"$;]+|[\s\S]/g;

/** The statements of the file, on one line each and without comments. */
function statements(sql: string): string[] {
  const all = [""];
  for (const [token] of sql.matchAll(TOKEN)) {
    if (token === ";") all.push("");
    else if (!token.startsWith("--")) all[all.length - 1] += token;
  }
  return all.map((s) => s.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim());
}
/** What runs when the file is applied: blocks as they are, the rest without its texts. */
const applied = (all: string[]) =>
  all.filter((s) => !/^(create (or replace )?function|comment on|grant|revoke) /i.test(s)).map((s) => (/^do /i.test(s) ? s : s.replace(/'(?:[^']|'')*'/g, "''")));

function calls(all: string[]): Array<{ call: string; safe: boolean }> {
  return applied(all).flatMap((s) =>
    [...s.matchAll(new RegExp(MODULE, "gi"))].map((m) => {
      const rest = s.slice(m.index + m[0].length).replace(new RegExp(`^(?:; perform ${MODULE})*;`), "");
      const inside = /\bbegin (?:perform [^;]+; )*(?:perform|select) [^;]*$/.test(s.slice(0, m.index));
      return { call: s.slice(Math.max(0, m.index - 30), m.index) + m[0], safe: inside && rest.startsWith(` exception ${SERVER} when others then null; end`) };
    }),
  );
}
/** Statements outside a function that name the table of a module, which its function creates. */
function repairs(all: string[], tables: string[]): Array<{ statement: string; safe: boolean }> {
  const table = new RegExp(`(?:(?<!['\\w])"?public"?\\.|\\b(?:update|from|into|join|table) (?:only |if exists )*)"?(?:${tables.join("|")})\\b`, "i");
  const guard = new RegExp(`^do .* exception ${SCHEMA}(?: or data_exception)? then perform set_config\\('arcanex\\.saltadas'[^;]+; raise warning [^;]+; end ?;? ?\\$`);
  return applied(all).filter((s) => table.test(s)).map((s) => ({ statement: s.slice(0, 200), safe: guard.test(s) }));
}
const moduleTables = (all: string[]) => [
  ...new Set(
    all
      .filter((s) => /^create (or replace )?function public\.fn_\w+_provisionar\(\)/i.test(s))
      .flatMap((f) => [...f.matchAll(/create table (?:if not exists )?(?:public\.)?([a-z0-9_]+)/gi)].map((t) => t[1]!)),
  ),
];

describe("the baseline touches an optional module only behind a guard", () => {
  const file = readFileSync("supabase/baseline.sql", "utf8");
  const all = statements(file);
  const tables = moduleTables(all);

  it("in the file as it is", () => {
    const found = calls(all);
    expect(found.length).toBeGreaterThanOrEqual(8);
    expect(found.filter((c) => !c.safe)).toEqual([]);
    expect(tables.length).toBeGreaterThanOrEqual(27);
    const blocks = repairs(all, tables);
    expect(blocks.length).toBeGreaterThanOrEqual(4);
    expect(blocks.filter((b) => !b.safe)).toEqual([]);
  });

  it("and in that file, without any one of its guards, it is caught", () => {
    const guards = [...file.matchAll(/^exception when syntax_error_or_access_rule_violation[^\n]*\n[^\n]*arcanex\.saltadas[^\n]*\n[^\n]*\n/gm)];
    expect(guards).toHaveLength(4);
    for (const g of guards) {
      const without = file.slice(0, g.index) + file.slice(g.index + g[0].length);
      expect(repairs(statements(without), tables).filter((b) => !b.safe), g[0]).toHaveLength(1);
    }
  });

  it.each([
    ["on its own", "select public.fn_studio_provisionar();"],
    ["read as a table", "select * from public.fn_studio_provisionar();"],
    ["in a block with no guard", "do $x$ begin if true then perform public.fn_novo_provisionar(); end if; end $x$;"],
    ["in a block that names its language first", "do language plpgsql $$ begin perform public.fn_novo_provisionar(); end $$;"],
    ["with a guard that also hides the errors of the server", "do $x$ begin perform fn_novo_provisionar(); exception when others then null; end $x$;"],
    ["in a guarded block, after the guard", `do $x$ begin begin perform 1; exception ${SERVER} when others then null; end; perform public.fn_novo_provisionar(); end $x$;`],
  ])("a new call %s is caught", (_where, sql) => {
    expect(calls(statements(`create table x ();\n${sql}\n`)).map((c) => c.safe)).toEqual([false]);
  });
  it("and one behind the guard is not", () => {
    expect(calls(statements(`select 1;\ndo $x$ begin if true then begin perform public.fn_novo_provisionar(); -- why\n exception ${SERVER} when others then null; end; end if; end $x$;`)).map((c) => c.safe)).toEqual([true]);
  });

  it.each([
    ["in a statement of its own", "alter table public.novo_itens add column if not exists x int;"],
    ["with no schema", "update novo_itens set x = 1;"],
    ["in quotes", 'delete from "public"."novo_itens";'],
    ["in capitals", "UPDATE PUBLIC.NOVO_ITENS SET x = 1;"],
    ["in a block with no guard", "do $x$ begin update public.novo_itens set x = 1; end $x$;"],
    ["in a block that skips it in silence", `do $x$ begin update public.novo_itens set x = 1; exception ${SCHEMA} then null; end $x$;`],
  ])("a new repair of a module's table %s is caught", (_where, sql) => {
    expect(repairs(statements(`create table x ();\n${sql}\n`), ["novo_itens"]).map((b) => b.safe)).toEqual([false]);
  });
});
