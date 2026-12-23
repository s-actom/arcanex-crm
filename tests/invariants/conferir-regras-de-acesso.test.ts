/**
 * conferir_regras_de_acesso (selfhost-kit/_common.sh) against the real schema.
 * The shell stubs never run its SQL: only a database shows whether it still sees
 * a table without RLS and the minimum-role fence.
 */
import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "./gov-helpers";

function check(): { code: string; findings: string } {
  const out = execFileSync(
    "bash",
    [
      "-c",
      `source selfhost-kit/_common.sh
pg_container(){ shift 3; docker exec -i "$TEST_DB_CONTAINER" psql -U postgres -d postgres "$@"; }
rc=0; conferir_regras_de_acesso >/dev/null || rc=$?
printf '%s\\n%s' "$rc" "$BASELINE_INESPERADO"`,
    ],
    { encoding: "utf8", env: { ...process.env, SUPABASE_DB_URL: "postgresql://unused@db/postgres" } },
  );
  const [code = "", ...rest] = out.split("\n");
  return { code, findings: rest.join("\n") };
}

afterAll(() => {
  sql(`drop table if exists public.zz_tabela_do_operador; revoke select on public.contacts from anon;`);
});

describe("conferir_regras_de_acesso", () => {
  it("accepts the schema the baseline builds", () => {
    expect(check()).toEqual({ code: "0", findings: "" });
  }, 120000);

  it("names a table without RLS open to the session, and both ways to fix it", () => {
    sql(`create table public.zz_tabela_do_operador (id int); grant select on public.zz_tabela_do_operador to authenticated;`);
    const result = check();
    sql(`drop table public.zz_tabela_do_operador;`);

    expect(result.code).toBe("1");
    expect(result.findings).toContain("tabela sem RLS aberta à sessão: zz_tabela_do_operador");
    expect(result.findings).toContain("alter table zz_tabela_do_operador enable row level security");
    expect(result.findings).toContain("revoke all on zz_tabela_do_operador from authenticated");
  }, 120000);

  it("still applies the minimum-role fence", () => {
    sql(`grant select on public.contacts to anon;`);
    const result = check();
    sql(`revoke select on public.contacts from anon;`);

    expect(result.code).toBe("1");
    expect(result.findings).toContain("anon com privilégio: contacts");
  }, 120000);
});
