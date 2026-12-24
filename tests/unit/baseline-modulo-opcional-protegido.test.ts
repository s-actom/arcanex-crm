/**
 * The kit applies `supabase/baseline.sql` in one transaction: an error in the function of an optional
 * module, called straight from the file, undoes the whole update and leaves a restore with the CRM
 * off. `fn_reaplicar_modulos_instalados()` suspends the module instead, so any other call must let
 * the error through only when it is the server's and not the module's.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const MODULE = String.raw`(?:public\.)?fn_(?:\w+_provisionar|financeiro_ligar_caixa_a_comanda|financeiro_declarar_secoes_lgpd)\(\)`;
const SERVER = "when deadlock_detected or serialization_failure or lock_not_available or insufficient_resources or io_error then raise;";

/** Calls outside the body of a function, that is, those the file itself makes when it is applied. */
function calls(sql: string): Array<{ call: string; safe: boolean }> {
  const code = sql.replace(/--[^\n]*/g, "").replace(/create (?:or replace )?function[\s\S]*?\bas\s+(\$\w*\$)[\s\S]*?\1/gi, "");
  return [...code.matchAll(/(?<=^|;)\s*do\s+(\$\w*\$)([\s\S]*?)\1|(?<=^|;)\s*select\s[^;$']*;/gi)].flatMap(([statement]) => {
    const flat = statement.replace(/\s+/g, " ");
    const guard = ` exception ${SERVER} when others then null; end`;
    return [...flat.matchAll(new RegExp(`(?:perform|select) ${MODULE}`, "gi"))].map((m) => {
      const rest = flat.slice(m.index! + m[0].length).replace(new RegExp(`^(?:; perform ${MODULE})*;`), "");
      return { call: m[0], safe: rest.startsWith(guard) && /\bbegin (?:perform [^;]+; )*$/.test(flat.slice(0, m.index)) };
    });
  });
}

describe("the baseline calls the function of an optional module only behind a guard", () => {
  it("in the file as it is", () => {
    const found = calls(readFileSync("supabase/baseline.sql", "utf8"));
    expect(found.length).toBeGreaterThanOrEqual(8);
    expect(found.filter((c) => !c.safe)).toEqual([]);
  });

  it.each([
    ["on its own", "select public.fn_studio_provisionar();"],
    ["in a block with no guard", "do $x$ begin if true then perform public.fn_novo_provisionar(); end if; end $x$;"],
    ["with a guard that also hides the errors of the server", "do $x$ begin perform fn_novo_provisionar(); exception when others then null; end $x$;"],
    ["in a guarded block, after the guard", `do $x$ begin begin perform 1; exception ${SERVER} when others then null; end; perform public.fn_novo_provisionar(); end $x$;`],
  ])("a new call %s is caught", (_where, sql) => {
    expect(calls(`create table x ();\n${sql}\n`).map((c) => c.safe)).toEqual([false]);
  });
  it("and one behind the guard is not", () => {
    expect(calls(`select 1;\ndo $x$ begin if true then begin perform public.fn_novo_provisionar(); -- why\n exception ${SERVER} when others then null; end; end if; end $x$;`).map((c) => c.safe)).toEqual([true]);
  });
});
