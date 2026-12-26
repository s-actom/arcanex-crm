/**
 * The self-host kit applies `supabase/baseline.sql` in ONE transaction, on a server it does not
 * configure: 64 locks per transaction and 60 connections is what a small Supabase has. That server
 * promises 4,928 entries, 64 x (1 + 60 connections + 3 autovacuum + 8 workers + 5 senders), and
 * every policy dropped holds one until commit. The file must stay below, with every optional module.
 *
 * And a module that fails must neither undo the whole update nor be blamed for the server's limits.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const container = process.env.TEST_DB_CONTAINER as string;
const template = process.env.TEST_DB_TEMPLATE_UMA_APLICACAO as string;
if (!container || !template) throw new Error("run through `pnpm test:db`");

const DB = "inv_baseline_one_transaction";
const LOCK_LIMIT = 4928;

function psql(db: string, input: string): { out: string; err: string; code: number | null } {
  const r = spawnSync(
    "docker",
    ["exec", "-i", container, "psql", "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1", "-qtA", "-f", "-"],
    { input, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  return { out: r.stdout.trim(), err: r.stderr, code: r.status };
}
function run(input: string): string {
  const r = psql(DB, input);
  if (r.code !== 0) throw new Error(r.err.split("\n").filter((l) => /ERROR|FATAL/.test(l)).join("\n") || r.err.slice(-500));
  return r.out;
}

beforeAll(() => {
  const r = psql("template1", `drop database if exists ${DB} with (force);\ncreate database ${DB} template ${template};\n`);
  if (r.code !== 0) throw new Error(r.err);
});
afterAll(() => {
  psql("template1", `drop database if exists ${DB} with (force);\n`);
});

describe("the baseline in one transaction", () => {
  it("fits the lock table with every optional module installed", () => {
    const modules = run(`
      select substring(proname from '^fn_(.*)_provisionar$') from pg_proc
       where pronamespace = 'public'::regnamespace and proname ~ '^fn_.*_provisionar$' order by 1;`).split("\n");
    expect(modules.length).toBeGreaterThanOrEqual(7);
    for (const m of modules) {
      run(`select public.fn_${m}_provisionar();
           insert into public.modulos_instalados (modulo, estado, reaplicado_em) values ('${m}', 'ativo', now())
             on conflict (modulo) do update set estado = 'ativo';`);
    }

    const baseline = readFileSync(path.join(process.cwd(), "supabase/baseline.sql"), "utf8");
    const out = run(`begin;
      set local arcanex.transacao_unica = 'on';
      select format('lock table %s in access exclusive mode', string_agg(c.oid::regclass::text, ', '))
        from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      \\gexec
      ${baseline}
      select 'LOCKS ' || count(*) from pg_locks where pid = pg_backend_pid() and not fastpath;
      select 'STATES ' || string_agg(distinct estado, ',') from public.modulos_instalados;
      commit;`);
    expect(out).toContain("STATES ativo");
    const locks = Number(out.match(/LOCKS (\d+)/)?.[1]);
    expect(locks).toBeGreaterThan(1000);
    expect(locks).toBeLessThan(LOCK_LIMIT);
  }, 300_000);

  it("rewrites a support lock only when it differs from the right one", () => {
    const snapshot = `select string_agg(oid || ':' || polrelid::regclass || ':' || polname, ',' order by polrelid, polname)
                        from pg_policy where polname like 'support\\_write\\_%';`;
    run("select public.fn_aplicar_travas_de_suporte();");
    const before = run(snapshot);
    run("select public.fn_aplicar_travas_de_suporte();");
    expect(run(snapshot)).toBe(before);
  });

  const rule = "fn_support_write_allowed(organization_id)";
  const shape = (table: string) => `select polname || '|' || polcmd::text || '|' || polpermissive::text || '|' || polroles::regrole[]::text
      || '|' || coalesce(pg_get_expr(polqual, polrelid), '-') || '|' || coalesce(pg_get_expr(polwithcheck, polrelid), '-')
      from pg_policy where polrelid = '${table}'::regclass and polname like 'support\\_write\\_%' order by 1;`;
  const right = [
    `support_write_delete|d|false|{authenticated}|${rule}|-`,
    `support_write_insert|a|false|{authenticated}|-|${rule}`,
    `support_write_update|w|false|{authenticated}|${rule}|${rule}`,
  ];

  it.each([
    ["missing", "update", ""],
    ["another command", "delete", `as restrictive for all to authenticated using (public.${rule})`],
    ["another role", "update", `as restrictive for update to anon using (public.${rule}) with check (public.${rule})`],
    ["one role too many", "insert", `as restrictive for insert to authenticated, anon with check (public.${rule})`],
    ["permissive", "update", `as permissive for update to authenticated using (public.${rule}) with check (public.${rule})`],
    ["another using", "update", `as restrictive for update to authenticated using (true) with check (public.${rule})`],
    ["another with check", "update", `as restrictive for update to authenticated using (public.${rule}) with check (true)`],
    ["no with check", "update", `as restrictive for update to authenticated using (public.${rule})`],
    ["the rule on another column", "insert", "as restrictive for insert to authenticated with check (public.fn_support_write_allowed(id))"],
  ])("puts back a support lock with the right name and %s", (_what, command, wrong) => {
    const name = `support_write_${command}`;
    run(`drop policy ${name} on public.contacts;${wrong ? `\ncreate policy ${name} on public.contacts ${wrong};` : ""}`);
    expect(run(shape("public.contacts")).split("\n")).not.toEqual(right);
    run("select public.fn_aplicar_travas_de_suporte();");
    expect(run(shape("public.contacts")).split("\n")).toEqual(right);
  });

  it("gives a new table its three locks in the same call, and takes them from a server-only one", () => {
    run(`create table public.inv_new_table (organization_id uuid);
         alter table public.inv_new_table enable row level security;
         grant insert on public.inv_new_table to authenticated;
         select public.fn_aplicar_travas_de_suporte();`);
    expect(run(shape("public.inv_new_table")).split("\n")).toEqual(right);
    run("revoke all on public.inv_new_table from authenticated; select public.fn_aplicar_travas_de_suporte();");
    expect(run(shape("public.inv_new_table"))).toBe("");
    run("drop table public.inv_new_table;");
  });
});

describe("the hidden-contact policies", () => {
  const snapshot = `select string_agg(oid || ':' || polrelid::regclass || ':' || polname, ',' order by polrelid, polname)
                      from pg_policy where polname ~ '^(contacto_escondido|pessoa_escondida|lote_alheio)_';`;
  const shape = (table: string, name: string) => `select polcmd::text || '|' || polpermissive::text || '|' || polroles::regrole[]::text
      || '|' || coalesce(pg_get_expr(polqual, polrelid), '-') || '|' || coalesce(pg_get_expr(polwithcheck, polrelid), '-')
      from pg_policy where polrelid = '${table}'::regclass and polname = '${name}';`;
  const baseline = () => readFileSync(path.join(process.cwd(), "supabase/baseline.sql"), "utf8");

  it("are left alone by the applier and by another application of the whole file", () => {
    run("select public.fn_aplicar_contacto_escondido();");
    const before = run(snapshot);
    expect(before.split(",").length).toBeGreaterThan(100);
    run("select public.fn_aplicar_contacto_escondido();");
    expect(run(snapshot)).toBe(before);
    run(`begin;\n${baseline()}\ncommit;`);
    expect(run(snapshot)).toBe(before);
  }, 300_000);

  it.each([
    ["missing", ""],
    ["an open rule", "as restrictive for select to authenticated using (true)"],
    ["permissive", "as permissive for select to authenticated using (true)"],
    ["another role", "as restrictive for select to anon using (true)"],
    ["another command", "as restrictive for all to authenticated using (true)"],
  ])("are put back when %s", (_what, wrong) => {
    const good = run(shape("public.crm_tasks", "contacto_escondido_select"));
    run(`drop policy contacto_escondido_select on public.crm_tasks;${wrong ? `\ncreate policy contacto_escondido_select on public.crm_tasks ${wrong};` : ""}`);
    run("select public.fn_aplicar_contacto_escondido();");
    expect(run(shape("public.crm_tasks", "contacto_escondido_select"))).toBe(good);
  });

  // ALTER keeps the comment, and so does nothing to prove the text is still the written one.
  it("are put back when edited by hand in place, and when left by an older version", () => {
    const good = run(shape("public.crm_tasks", "contacto_escondido_select"));
    run("alter policy contacto_escondido_select on public.crm_tasks using (true);");
    run("select public.fn_aplicar_contacto_escondido();");
    expect(run(shape("public.crm_tasks", "contacto_escondido_select"))).toBe(good);

    // An older version wrote no mark, or a mark for another text.
    for (const mark of ["null", "'older'"]) {
      const before = run(snapshot);
      run(`comment on policy contacto_escondido_select on public.crm_tasks is ${mark};`);
      run("select public.fn_aplicar_contacto_escondido();");
      expect(run(snapshot)).not.toBe(before);
    }

    const person = run(shape("public.people", "pessoa_escondida_select"));
    run("alter policy pessoa_escondida_select on public.people using (true);");
    run(`begin;\n${baseline()}\ncommit;`);
    expect(run(shape("public.people", "pessoa_escondida_select"))).toBe(person);
  }, 300_000);
  // Same text, other clause: the mark has to tell the two apart or the old policy stays.
  it("are rewritten when the text moves from USING to WITH CHECK", () => {
    const write = (using: string, check: string) =>
      `select private.fn_repor_politica('crm_tasks', 'mark_probe', 'update', ${using}, ${check});`;
    const after = run(`begin;
${write("'true'", "null")}
${write("null", "'true'")}
${shape("public.crm_tasks", "mark_probe")}
rollback;`);
    expect(after).toContain("w|false|{authenticated}|-|true");
  });

  it.each([
    ["select", "private.fn_regra_do_contacto"],
    ["insert", "private.fn_ligacoes_do_contacto"],
  ])("stop with the table name when the %s rule comes out empty", (_cmd, writer) => {
    const good = run(snapshot);
    expect(() =>
      run(`begin;
create or replace function ${writer}(p_tabela text) returns text language sql as 'select null::text';
select public.fn_aplicar_contacto_escondido();
commit;`),
    ).toThrow(/contacto_escondido: empty rule for (crm_leads|conversations|crm_tasks|calendar_appointments|\w+)/);
    expect(run(snapshot)).toBe(good);
  });
});

describe("a data repair on the table of a module", () => {
  const apply = (before: string) =>
    run(`begin;
      set local arcanex.transacao_unica = 'on';
      set local client_min_messages = error;
      ${before}
      ${readFileSync(path.join(process.cwd(), "supabase/baseline.sql"), "utf8")}
      select 'SKIPPED ' || coalesce(current_setting('arcanex.saltadas', true), '');
      rollback;`);
  const otherType = (table: string, column: string) =>
    `alter table public.${table} drop column ${column} cascade; alter table public.${table} add column ${column} integer not null default 1;`;

  // Another type fails as data (22P02), and not as a column that is missing.
  it.each([
    ["sales.status", "financeiro", "0352 sales (22P02)"],
    ["honorarios_parcelas.currency", "honorarios", "0770 honorarios_parcelas (42883)"],
  ])("%s of another type: the file goes in and says what it did not do", (what, module, said) => {
    const [table, column] = what.split(".") as [string, string];
    const out = apply(`select public.fn_${module}_provisionar(); ${otherType(table, column)}`);
    expect(out.match(/SKIPPED (.*)/)?.[1]?.split(",")).toContain(said);
  }, 300_000);

  // The block that takes tables out of realtime reads no module: a table left there has to be heard of.
  it("an error in the realtime publication is not taken for a broken module", () => {
    expect(() =>
      apply(
        `do $p$ begin if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then create publication supabase_realtime; end if; end $p$;
         do $p$ begin alter publication supabase_realtime add table public.ai_agents; exception when duplicate_object then null; end $p$;
         create function public.inv_refuse_publication() returns event_trigger language plpgsql as $f$
           begin if current_query() like '%tablename = ''ai_agents''%' then raise exception 'refused' using errcode = '42501'; end if; end $f$;
         create event trigger inv_refuse_publication on ddl_command_start when tag in ('ALTER PUBLICATION') execute function public.inv_refuse_publication();`,
      ),
    ).toThrow(/refused/);
  }, 300_000);
});

describe("an optional module that fails", () => {
  const provision = (body: string) => `create or replace function public.fn_ouvidoria_provisionar() returns void
    language plpgsql security definer set search_path = public as $p$ begin ${body} end $p$;`;
  const state = "select estado || '|' || coalesce(motivo_suspensao, '') from public.modulos_instalados where modulo = 'ouvidoria';";

  it("is suspended with its reason and the rest of the transaction is kept", () => {
    run(provision("raise exception 'relation \"x\" already exists';"));
    const r = psql(DB, `begin; set local arcanex.transacao_unica = 'on';
      select public.fn_reaplicar_modulos_instalados(); select public.fn_conferir_modulos_instalados(); commit;`);
    expect(r.code).toBe(0);
    expect(r.err).toContain("modulo suspenso na atualizacao: ouvidoria");
    expect(run(state)).toBe('suspenso|P0001: relation "x" already exists');
  }, 120_000); // applies every optional module: 11 to 27 s on a usual runner, 43 s on a busy one

  it("is not suspended when the server ran out of memory or disk", () => {
    run(`update public.modulos_instalados set estado = 'ativo', motivo_suspensao = null where modulo = 'ouvidoria';`);
    for (const [code, message] of [["53200", "out of shared memory"], ["53100", "No space left on device"], ["58030", "could not write block"]]) {
      run(provision(`raise exception using errcode = '${code}', message = '${message}';`));
      expect(() => run("select public.fn_reaplicar_modulos_instalados();")).toThrow(message);
      expect(run(state)).toBe("ativo|");
    }
  }, 120_000); // applies every optional module again, three times: 39 s on a busy machine
});
