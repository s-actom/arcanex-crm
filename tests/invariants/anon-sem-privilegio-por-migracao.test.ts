/**
 * 9802 — A BASE UPDATED BY MIGRATIONS ONLY ENDS WITH THE SAME `anon` PRIVILEGES AS ONE BUILT BY THE BASELINE.
 *
 * The state of an older installation (default privileges and a direct grant) is put back inside a transaction, the
 * migration runs over it, and nothing of `anon` on tables or sequences may remain.
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const MIGRACAO = readFileSync(
  `supabase/migrations/${readdirSync("supabase/migrations").find((f) => f.endsWith("_9802_papel_minimo_por_tabela.sql"))}`,
  "utf8",
);
const SOBRA = `select (select count(*) from pg_default_acl d, unnest(d.defaclacl) a
            where d.defaclnamespace = 'public'::regnamespace and d.defaclobjtype in ('r','S') and a::text like 'anon=%')
       || '|' || (select count(*) from pg_class c, lateral aclexplode(c.relacl) x
            where c.relnamespace = 'public'::regnamespace and x.grantee = 'anon'::regrole);`;
const ANTIGO = `alter default privileges for role postgres in schema public grant all on tables to anon;
  alter default privileges for role postgres in schema public grant all on sequences to anon;
  grant all on public.contacts to anon;`;
// The same leftover under the database owner that applies the schema when SUPABASE_DB_ADMIN_URL is set.
const ANTIGO_DO_DONO = `do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'supabase_admin') then create role supabase_admin; end if;
  end $$;
  alter default privileges for role supabase_admin in schema public grant all on tables to anon;
  alter default privileges for role supabase_admin in schema public grant all on sequences to anon;`;

const medir = (passos: string) => lastLine(sql(`begin;\n${passos}\n${SOBRA}\nrollback;`).split("\nROLLBACK")[0]!);

describe("anon em tabelas e sequências", () => {
  it("o instrumento vê o estado antigo", () => {
    expect(medir(ANTIGO)).toMatch(/^2\|[1-9]\d*$/);
  });

  it("a base instalada não dá nada ao anon", () => {
    expect(medir("")).toBe("0|0");
  });

  it("a migração retira os privilégios por omissão e os já dados", () => {
    expect(medir(`${ANTIGO}\n${MIGRACAO}`)).toBe("0|0");
  });

  it("a migração retira também os do dono `supabase_admin`", () => {
    expect(medir(`${ANTIGO_DO_DONO}\n${MIGRACAO}`)).toBe("0|0");
  });
});
