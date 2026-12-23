/**
 * An operator may keep tables of their own in `public`, created by another role. Applying the
 * baseline must leave them as they are: the routines that walk every table used to change them too,
 * and the update stopped with `must be owner of table`.
 *
 * The role that applies here is not a superuser, as on a hosted Supabase, and it owns the schema's
 * objects: a `security definer` function that belonged to the superuser would reach every table.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const container = process.env.TEST_DB_CONTAINER as string;
const template = process.env.TEST_DB_TEMPLATE_UMA_APLICACAO as string;
if (!container || !template) throw new Error("run through `pnpm test:db`");

const DB = "inv_another_owner";

function psql(db: string, input: string): { out: string; err: string; code: number | null } {
  const r = spawnSync(
    "docker",
    ["exec", "-i", container, "psql", "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1", "-qtA", "-f", "-"],
    { input, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  return { out: r.stdout.trim(), err: r.stderr.split("\n").filter((l) => /ERROR|FATAL/.test(l)).join("\n"), code: r.status };
}
const clean = `drop database if exists ${DB} with (force);
  drop role if exists inv_applies;
  drop role if exists inv_operator;`;

beforeAll(() => {
  const made = psql("template1", `${clean}
    create database ${DB} template ${template};
    create role inv_operator;
    create role inv_applies createrole;
    grant postgres to inv_applies;
    grant authenticated to inv_applies with admin option;`);
  if (made.code !== 0) throw new Error(made.err);
  const tables = psql(DB, `
    grant all on schema public to inv_applies;
    do $f$ declare o record; begin
      for o in select format('%s %s', case c.relkind when 'v' then 'view' when 'm' then 'materialized view' when 'S' then 'sequence' else 'table' end, c.oid::regclass) as what
                 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'S')
                  and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype in ('a', 'i', 'e'))
               union all
               select format('routine %s', p.oid::regprocedure) from pg_proc p where p.pronamespace = 'public'::regnamespace
                  and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
      loop execute format('alter %s owner to inv_applies', o.what); end loop;
    end $f$;
    grant usage, create on schema public to inv_operator;
    create table public.operator_open (id uuid, organization_id uuid, contact_id uuid references public.contacts(id));
    create table public.operator_closed (id uuid, organization_id uuid);
    create policy papel_minimo_insert on public.operator_closed as restrictive for insert to authenticated
      with check (public.fn_role_at_least(organization_id, 'agent'));
    create table public.operator_visitors (id uuid);
    create table public.m_operator (id uuid); -- the prefix of extension tables, but nobody installed it
    grant select on public.m_operator to authenticated;
    create sequence public.operator_seq;
    create view public.operator_view as select 1 as one;
    create function public.operator_fn() returns int language sql security definer as 'select 1';
    revoke all on function public.operator_fn() from public, authenticated, service_role;
    grant execute on function public.operator_fn() to anon;
    grant all on public.operator_open, public.operator_closed, public.operator_view to anon, authenticated;
    revoke all on public.operator_visitors from authenticated, service_role;
    grant select on public.operator_visitors to anon;
    grant all on sequence public.operator_seq to anon;
    alter table public.operator_open disable row level security;
    alter table public.operator_closed enable row level security;
    alter table public.operator_open owner to inv_operator;
    alter table public.operator_closed owner to inv_operator;
    alter table public.operator_visitors owner to inv_operator;
    alter table public.m_operator owner to inv_operator;
    alter sequence public.operator_seq owner to inv_operator;
    alter view public.operator_view owner to inv_operator;
    alter function public.operator_fn() owner to inv_operator;`);
  if (tables.code !== 0) throw new Error(tables.err);
}, 60_000);
afterAll(() => {
  psql("template1", clean);
});

describe("a table of another owner", () => {
  it("does not stop the baseline, and stays exactly as it was", () => {
    const picture = `
      select c.relname, pg_get_userbyid(c.relowner), c.relrowsecurity, c.relacl::text,
             (select string_agg(p.polname, ',' order by p.polname) from pg_policy p where p.polrelid = c.oid),
             (select count(*) from pg_index i where i.indrelid = c.oid)
        from pg_class c where c.relname like 'operator\\_%' or c.relname = 'm_operator'
      union all select proname, pg_get_userbyid(proowner), prosecdef, proacl::text, null, null from pg_proc where proname = 'operator_fn'
      order by 1;`;
    const before = psql(DB, picture).out;
    expect(before).toContain("operator_open|inv_operator|f|");
    const baseline = readFileSync(path.join(process.cwd(), "supabase/baseline.sql"), "utf8");
    const applied = psql(DB, `set role inv_applies;\nbegin;\n${baseline}\ncommit;`);
    expect(applied.err).toBe("");
    expect(applied.code).toBe(0);
    expect(psql(DB, picture).out).toBe(before);
  }, 300_000);

  // `inv_applies` is a member of `authenticated`, as on Supabase, and for a member a revoke that does
  // nothing is only a warning. For an account that is not, it is an error.
  it("the prefix of extension tables is no reason to touch it", () => {
    const closed = psql(DB, `begin;
      create role inv_closes;
      grant usage, create on schema public to inv_closes;
      alter function public.fn_fechar_privilegios_de_tabela() owner to inv_closes;
      set local role inv_closes;
      select public.fn_fechar_privilegios_de_tabela();
      rollback;`);
    expect(closed.err).toBe("");
    expect(closed.code).toBe(0);
  });

  it("a table of the product that belongs to somebody else still stops it", () => {
    psql(DB, "alter table public.contacts owner to inv_operator;");
    const baseline = readFileSync(path.join(process.cwd(), "supabase/baseline.sql"), "utf8");
    const applied = psql(DB, `set role inv_applies;\nbegin;\n${baseline}\ncommit;`);
    expect(applied.code).not.toBe(0);
    expect(applied.err).toContain("must be owner of table contacts");
  }, 300_000);
});
