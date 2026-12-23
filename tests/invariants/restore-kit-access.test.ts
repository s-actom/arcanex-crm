/**
 * The SQL of backup.sh and restore.sh against a real Postgres: the two halves of
 * the access check (`conferir_regras_de_acesso`) and the permissions a backup
 * reads from the catalog. Uses its own two databases in the test container, so
 * nothing here depends on, or changes, the schema of the other invariants.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, afterAll, describe, expect, it } from "vitest";

const container = process.env.TEST_DB_CONTAINER ?? "";
const kit = process.env.KIT_UNDER_TEST ?? "selfhost-kit";

function psql(database: string, script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", container, "psql", "-U", "postgres", "-d", database, "-qAt", "-v", "ON_ERROR_STOP=1"],
    { input: script, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

/** Runs the kit function itself; only the transport to psql is replaced. */
function accessCheck(): { code: number; output: string } {
  const script = `
    source "${kit}/_common.sh"
    pg_container() { while [ "$1" != psql ]; do shift; done; shift 2
      docker exec -i "$TEST_DB_CONTAINER" psql -U postgres -d kit_access "$@"; }
    SUPABASE_DB_URL=unused BASELINE_TENTATIVAS=1
    if conferir_regras_de_acesso; then echo CLEAN; else printf '%s\\n' "$BASELINE_INESPERADO"; exit 1; fi`;
  try {
    return { code: 0, output: execFileSync("bash", ["-c", script], { encoding: "utf8" }) };
  } catch (e) {
    const failed = e as { status: number; stdout: string };
    return { code: failed.status, output: String(failed.stdout) };
  }
}

const roles = `do $$ declare r text; begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if to_regrole(r) is null then execute format('create role %I nologin', r); end if;
  end loop; end $$;`;

const objects = `
  create table public.notes(id int, organization_id int);
  create sequence public.counter;
  create view public.seen as select 1 as x;
  create function public.total(n public.notes) returns int language sql security definer as 'select 1';
  create table public."odd
GRANT ALL ON SCHEMA public TO anon;"(id int);`;

const permissions = `
  revoke usage on schema public from public;
  grant usage on schema public to authenticated;
  grant select, update(id) on public.notes to authenticated;
  grant select on public."odd
GRANT ALL ON SCHEMA public TO anon;" to authenticated;
  revoke all on function public.total(public.notes) from public;
  grant execute on function public.total(public.notes) to authenticated;
  alter default privileges in schema public grant select on tables to authenticated;`;

const snapshot = `
  select 'rel ' || c.relname || ' ' || coalesce(a.grantee::regrole::text, '') || ' ' || coalesce(a.privilege_type, '')
    from pg_class c left join lateral aclexplode(coalesce(c.relacl, acldefault(
      case c.relkind when 'S' then 's'::"char" else 'r'::"char" end, c.relowner))) a on true
   where c.relnamespace = 'public'::regnamespace
  union all select 'col ' || att.attname || ' ' || a.grantee::regrole::text || ' ' || a.privilege_type
    from pg_attribute att join pg_class c on c.oid = att.attrelid, aclexplode(att.attacl) a
   where c.relnamespace = 'public'::regnamespace
  union all select 'fn ' || p.proname || ' ' || a.grantee::regrole::text || ' ' || a.privilege_type
    from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   where p.pronamespace = 'public'::regnamespace
  union all select 'schema ' || a.grantee::regrole::text || ' ' || a.privilege_type
    from pg_namespace n, aclexplode(n.nspacl) a where n.nspname = 'public'
  order by 1`;

describe.skipIf(!container)("backup and restore SQL against a real database", () => {
  beforeAll(() => {
    psql("postgres", roles);
    for (const db of ["kit_access", "kit_copy"]) {
      psql("postgres", `drop database if exists ${db} with (force)`);
      psql("postgres", `create database ${db} template template0`);
    }
  });
  afterAll(() => {
    for (const db of ["kit_access", "kit_copy"]) psql("postgres", `drop database if exists ${db} with (force)`);
  });

  it("reproduces the source permissions from the catalog, hostile names included", () => {
    psql("kit_access", objects + permissions);
    const tail = psql("kit_access", readFileSync(`${kit}/_permissoes-da-copia.sql`, "utf8"));
    // Same objects, a destination that grants everything by default.
    psql("kit_copy", `alter default privileges in schema public grant all on tables to anon, authenticated;
      ${objects} ${readFileSync(`${kit}/_fecho-do-restauro.sql`, "utf8")}`);
    psql("kit_copy", tail);
    expect(psql("kit_copy", snapshot)).toBe(psql("kit_access", snapshot));
  }, 120000);

  it("flags a table without RLS and a definer function an anonymous visitor can run", () => {
    psql("kit_access", `drop schema public cascade; create schema public; grant usage on schema public to authenticated, anon;
      create table public.open_table(id int); grant select on public.open_table to authenticated;
      create function public.open_fn() returns int language sql security definer as 'select 1';`);
    const result = accessCheck();
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain("open_table");
    expect(result.output).toContain("open_fn()");
    expect(result.output).toContain("não se aplica");
  }, 120000);

  it("applies the minimum-role fence only once it exists", () => {
    psql("kit_access", `drop schema public cascade; create schema public;
      create table public.org_table(organization_id int); alter table public.org_table enable row level security;
      grant insert on public.org_table to authenticated; grant select on public.org_table to anon;`);
    expect(accessCheck().code).toBe(0);
    psql("kit_access", `create function public.fn_aplicar_papel_minimo() returns void language sql as '';`);
    const fenced = accessCheck();
    expect(fenced.code, fenced.output).toBe(1);
    expect(fenced.output).toContain("anon com privilégio: org_table");
    expect(fenced.output).toContain("sem papel mínimo declarado: org_table");
    psql("kit_access", `revoke select on public.org_table from anon;
      create policy papel_minimo_insert on public.org_table as restrictive for insert with check (true);
      create policy papel_minimo_update on public.org_table as restrictive for update using (true);
      create policy papel_minimo_delete on public.org_table as restrictive for delete using (true);`);
    const declared = accessCheck();
    expect(declared.code, declared.output).toBe(0);
  }, 120000);

  it("after an old backup, closes what the product does not declare", () => {
    psql("kit_access", `drop schema public cascade; create schema public;
      create table public.contacts(id int); create table public.operator_table(id int);
      create function public.operator_fn() returns int language sql security definer as 'select 1';
      grant all on public.contacts, public.operator_table to anon, authenticated;`);
    const project = mkdtempSync(join(tmpdir(), "kit-sweep-"));
    mkdirSync(join(project, "supabase"));
    writeFileSync(join(project, "supabase/baseline.sql"), "CREATE TABLE public.contacts (id int);\n");
    try {
      execFileSync("bash", ["-c", `
        set -euo pipefail
        eval "$(sed -n '/^nomes_do_produto() {/,/^# What the product does not declare/p' "${kit}/restore.sh")"
        pg_container() { while [ "$1" != psql ]; do shift; done; shift 2
          docker exec -i "$TEST_DB_CONTAINER" psql -U postgres -d kit_access "$@"; }
        url_do_restore() { echo unused; }
        PROJECT_DIR="$1"; fechar_o_que_o_produto_nao_declara`, "_", project], { stdio: "pipe" });
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
    expect(psql("kit_access", `select has_table_privilege('anon','public.operator_table','select')::text
      || has_function_privilege('authenticated','public.operator_fn()','execute')::text
      || has_table_privilege('authenticated','public.contacts','select')::text`)).toBe("falsefalsetrue");
  }, 120000);

  it("lists only the policies the product does not declare, however the baseline writes them", () => {
    psql("kit_access", `drop schema public cascade; create schema public;
      create table public.contacts(id int);
      create policy plain_name on public.contacts using (true);
      create policy "Quoted name" on public.contacts using (true);
      create policy operator_policy on public.contacts using (true);
      create policy tenant_isolation_contacts_all on public.contacts using (true);`);
    const project = mkdtempSync(join(tmpdir(), "kit-list-"));
    mkdirSync(join(project, "supabase"));
    writeFileSync(join(project, "supabase/baseline.sql"), `CREATE TABLE public.contacts (id int);
create policy plain_name on public.contacts using (true);
CREATE POLICY "Quoted name" ON "public"."contacts" USING (true);
execute format('create policy tenant_isolation_%s_all on public.%I for all', r.relname, r.relname);
`);
    try {
      const output = execFileSync("bash", ["-c", `
        set -euo pipefail
        source "${kit}/_common.sh"
        eval "$(sed -n '/^nomes_do_produto() {/,/^}/p;/^listar_o_que_o_produto_nao_declara() {/,/^}/p' "${kit}/restore.sh")"
        pg_container() { while [ "$1" != psql ]; do shift; done; shift 2
          docker exec -i "$TEST_DB_CONTAINER" psql -U postgres -d kit_access "$@"; }
        url_do_restore() { echo unused; }
        PROJECT_DIR="$1"; listar_o_que_o_produto_nao_declara`, "_", project], { encoding: "utf8" });
      expect(output).toContain("operator_policy");
      expect(output).not.toContain("plain_name");
      expect(output).not.toContain("Quoted name");
      expect(output).not.toContain("tenant_isolation_contacts_all");
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }, 120000);
});
