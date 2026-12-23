/**
 * `aplicar_banco` (selfhost-kit/_common.sh): the database step of install, update and restore, run
 * for real against Postgres. Only the transport to psql is replaced. Most cases apply a small file
 * instead of the baseline: what is under test is the transaction, not the schema.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const container = process.env.TEST_DB_CONTAINER as string;
const template = process.env.TEST_DB_TEMPLATE_UMA_APLICACAO as string;
if (!container || !template) throw new Error("run through `pnpm test:db`");

const DB = "inv_kit_step";
const dir = mkdtempSync(join(tmpdir(), "kit-step-"));

function sql(script: string, database = DB, stop = true): string {
  return execFileSync(
    "docker",
    ["exec", "-i", container, "psql", "-U", "postgres", "-d", database, "-qtA", "-v", `ON_ERROR_STOP=${stop ? 1 : 0}`],
    { input: script, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 },
  ).trim();
}
/** Everything the step could change: tables, columns, policies, functions, privileges, and the door. */
const picture = () =>
  sql(`select md5(string_agg(x, '|' order by x)) from (
    select c.relname || coalesce(c.relacl::text, '') || c.relrowsecurity::text from pg_class c where c.relnamespace = 'public'::regnamespace
    union all select attrelid::regclass || attname || atttypid from pg_attribute a join pg_class c on c.oid = attrelid where c.relnamespace = 'public'::regnamespace
    union all select polrelid::regclass || polname || coalesce(pg_get_expr(polqual, polrelid), '') from pg_policy
    union all select p.oid::regprocedure || md5(prosrc) || coalesce(proacl::text, '') from pg_proc p where pronamespace = 'public'::regnamespace
    union all select nspacl::text from pg_namespace where nspname = 'public') t(x);`);
const until = async (condition: () => boolean, what: string) => {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`never happened: ${what}`);
};

type Run = { rc: number; state: string; tries: number; cause: string; warnings: string; screen: string; log: string };

/**
 * `answer` filters what psql prints before the kit reads it, `after` is SQL sent on the same
 * connection once the step has ended, `silent` makes every later question fail.
 */
function script(file: string, o: { user?: string; answer?: string; after?: string; silent?: boolean; options?: string } = {}) {
  return `
    set -uo pipefail
    KIT_DIR="$PWD/selfhost-kit"; source "$KIT_DIR/_common.sh"; set +e
    PROJECT_DIR="${dir}"; SUPABASE_DB_URL=unused; BANCO_PAUSA_S=0.3
    pg_container() {
      local i=""; [ "$1" != -i ] || { i=-i; shift; }; shift 3
      if [ -n "$i" ]; then
        { cat; printf '%s\\n' ${JSON.stringify(o.after ?? "")}; } | docker exec -i ${o.options ? `-e PGOPTIONS="${o.options}"` : ""} "$TEST_DB_CONTAINER" psql -U ${o.user ?? "postgres"} -d ${DB} "$@" 2>&1 ${o.answer ? `| ${o.answer}` : ""}
      else
        ${o.silent ? 'case "$*" in *pg_xact_status*) return 2 ;; esac' : ""}
        docker exec "$TEST_DB_CONTAINER" psql -U ${o.user ?? "postgres"} -d ${DB} "$@"
      fi
    }
    aplicar_banco "${file}" "${dir}/banco.log"; rc=$?
    printf '\\n@@%s@@%s@@%s@@%s@@%s@@' "$rc" "$BANCO_ESTADO" "$BANCO_TENTATIVAS" "$BANCO_CAUSA" "$BANCO_AVISOS"`;
}
const read = (out: string): Run => {
  const [screen = "", rc, state = "", tries, cause = "", warnings = ""] = out.split("@@");
  let log = "";
  try { log = readFileSync(join(dir, "banco.log"), "utf8"); } catch { /* not written */ }
  return { rc: Number(rc), state, tries: Number(tries), cause, warnings, screen, log };
};
const apply = (file: string, o?: Parameters<typeof script>[1]): Run =>
  read(spawnSync("bash", ["-c", script(file, o)], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout);
const small = (body: string): string => {
  const file = join(dir, "small.sql");
  writeFileSync(file, `SET statement_timeout = 0;\nSET lock_timeout = 0;\nSET idle_in_transaction_session_timeout = 0;\nSET row_security = off;\n${body}\n`);
  return file;
};
const kids: ChildProcess[] = [];
/** A session of somebody else that holds `messages` for `seconds`. */
function holder(seconds: number, table = "messages") {
  const child = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", DB, "-qtA"], { stdio: ["pipe", "ignore", "ignore"] });
  child.stdin!.end(`set application_name = 'somebody'; begin; lock table public.${table} in access share mode; select pg_sleep(${seconds}); commit;\n`);
  kids.push(child);
}
const held = (n: number) => until(() => Number(sql("select count(*) from pg_locks l join pg_stat_activity a using (pid) where a.application_name = 'somebody' and l.granted and l.mode = 'AccessShareLock' and l.relation in ('public.messages'::regclass, 'public.contacts'::regclass, 'public.crm_leads'::regclass);")) >= n, "lock held");
const release = () => sql("select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'somebody';", "template1");

beforeAll(() => {
  sql(`drop database if exists ${DB} with (force);`, "template1");
  sql(`create database ${DB} template ${template};`, "template1");
  sql(`drop role if exists inv_step_applies; drop role if exists inv_step_operator;
       create role inv_step_applies login createrole; grant postgres to inv_step_applies; grant authenticated to inv_step_applies with admin option;
       create role inv_step_operator;`, "template1");
  sql(`create table public.step_customers (id int primary key, email text);
       revoke all on public.step_customers from anon, authenticated;
       insert into public.step_customers values (1, 'secret@customer.example');`);
}, 120_000);
beforeEach(() => { release(); });
afterAll(() => {
  release();
  kids.forEach((k) => k.kill("SIGKILL"));
  sql(`drop database if exists ${DB} with (force);`, "template1");
  sql("drop role if exists inv_step_applies; drop role if exists inv_step_operator;", "template1");
  rmSync(dir, { recursive: true, force: true });
});

describe("the database step", () => {
  it("applies the baseline in one go, within the messages a distant database can afford", () => {
    const since = new Date().toISOString();
    const run = apply("$PWD/supabase/baseline.sql", { options: "-c log_statement=all" });
    expect(run).toMatchObject({ rc: 0, state: "gravado", tries: 1, cause: "" });
    const messages = spawnSync("docker", ["logs", "--since", since, container], { encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 }).stderr
      .split("\n").filter((l) => l.includes("LOG:  statement: ")).length;
    expect(messages).toBeGreaterThan(1000);
    expect(messages).toBeLessThanOrEqual(8500);
  }, 300_000);

  it("keeps the log to the owner, and leaves nothing set in a connection that a pooler shares", () => {
    const settings = "select 'LEFT ' || name || '=' || setting from pg_settings where name in ('row_security', 'statement_timeout', 'lock_timeout', 'idle_in_transaction_session_timeout', 'application_name', 'client_min_messages') order by name;";
    const run = apply(small("create table if not exists public.step_a (id int); revoke all on public.step_a from anon, authenticated;"), { after: `\\\\o\n${settings}` });
    expect(run.state).toBe("gravado");
    expect(statSync(join(dir, "banco.log")).mode & 0o777).toBe(0o600);
    const fresh = sql(settings).replace(/LEFT application_name=.*/, "LEFT application_name=psql");
    // The filter keeps only the kit's own lines, so the settings are read from the server here.
    const direct = spawnSync("bash", ["-c", `KIT_DIR="$PWD/selfhost-kit"; source "$KIT_DIR/_common.sh"; { sql_da_transacao "${small("select 1;")}"; printf '%s\\n' '\\o' "${settings}"; } | docker exec -i "$TEST_DB_CONTAINER" psql -U postgres -d ${DB} -qtA -f -`], { encoding: "utf8" }).stdout;
    expect(direct.split("\n").filter((l) => l.startsWith("LEFT")).join("\n")).toBe(fresh);
  }, 60_000);

  it.each([
    ["a unique index", "insert into public.step_customers values (2, 'secret@customer.example'); create unique index step_u on public.step_customers (email);", "23505", "step_u"],
    ["a check over existing rows", "alter table public.step_customers add constraint step_short check (length(email) < 3);", "23514", "step_short"],
    ["a value in the message", "alter table public.step_customers alter column email type int using email::int;", "22P02", "integer"],
    ["an object that depends on it", "create view public.step_v as select email from public.step_customers; alter table public.step_customers drop column email;", "2BP01", "view step_v depends on"],
    ["the commit itself", "create table public.step_d (id int, constraint step_d_u unique (id) deferrable initially deferred); revoke all on public.step_d from anon, authenticated; set constraints all deferred; insert into public.step_d values (7), (7);", "23505", "step_d_u"],
  ])("undoes everything and names the object and the cause: %s", (_what, body, code, object) => {
    const before = picture();
    const run = apply(small(`create table public.step_b (id int); revoke all on public.step_b from anon, authenticated; ${body}`));
    expect(run).toMatchObject({ rc: 1, state: "desfeito", tries: 1 });
    expect(run.cause).toContain(code);
    expect(run.cause).toContain(object);
    expect(run.cause + run.log + run.screen).not.toContain("secret@customer.example");
    expect(picture()).toBe(before);
  }, 60_000);

  it("reads the code and not the words, with the server in another language", async () => {
    execFileSync("docker", ["exec", container, "localedef", "--no-archive", "-i", "pt_BR", "-c", "-f", "UTF-8", "pt_BR.UTF-8"]);
    sql(`alter database ${DB} set lc_messages = 'pt_BR.UTF-8';`, "template1");
    try {
      expect(sql("\\set VERBOSITY terse\ndo $$ begin perform 1/0; exception when others then raise notice '%', sqlerrm; end $$;", DB)).toBe("");
      const run = apply(small("insert into public.step_customers values (1, 'secret@customer.example');"));
      expect(run).toMatchObject({ rc: 1, state: "desfeito", tries: 1 });
      expect(run.cause).toMatch(/^ERRO: +23505: /);
      expect(apply(small("do $$ begin raise exception 'forced' using errcode = '40P01'; end $$;"))).toMatchObject({ rc: 1, state: "desfeito", tries: 2 });
      holder(60);
      await held(1);
      expect(apply(small("select 1;"))).toMatchObject({ rc: 3, state: "preso", tries: 5 });
    } finally {
      sql(`alter database ${DB} reset lc_messages;`, "template1");
    }
  }, 120_000);

  it("does not commit when a rule is missing: a closed door stays closed", () => {
    sql("revoke usage on schema public from public, anon, authenticated;");
    try {
      const before = picture();
      const missing = apply(small("create table if not exists contacts (id int); grant usage on schema public to anon, authenticated; create policy step_gone on public.contacts for select to authenticated using (true); do $$ begin execute 'drop policy step_gone on public.contacts'; end $$; grant select on public.contacts to anon;"));
      expect(missing).toMatchObject({ rc: 1, state: "desfeito", tries: 1 });
      expect(missing.cause.split("\n")).toEqual(["falta uma regra de isolamento: step_gone (contacts)", "um visitante tem acesso a: contacts"]);
      expect(picture()).toBe(before);
      expect(apply("$PWD/supabase/baseline.sql")).toMatchObject({ rc: 0, state: "gravado" });
      expect(sql("select has_schema_privilege('authenticated', 'public', 'usage');")).toBe("t");
    } finally {
      sql("grant usage on schema public to public, anon, authenticated;");
    }
  }, 120_000);

  it("tries five times only to get hold of the tables, and says that nothing changed", async () => {
    const before = picture();
    holder(60);
    await held(1);
    const run = apply(small("create table public.step_c (id int);"));
    expect(run).toMatchObject({ rc: 3, state: "preso", tries: 5 });
    expect(run.screen).toContain("(5 de 5)");
    expect(run.screen).toContain("somebody");
    expect(picture()).toBe(before);
  }, 120_000);

  it("bounds the wait for all the tables together, not for each one", async () => {
    // Freed in the order in which the step asks for them, so that no single wait reaches its own limit.
    sql("select relname from pg_class where oid in ('public.messages'::regclass, 'public.contacts'::regclass, 'public.crm_leads'::regclass) order by oid;")
      .split("\n").forEach((table, i) => holder(4 * (i + 1), table));
    await held(3);
    const run = apply(small("select 1;"));
    expect(run.state).toBe("gravado");
    expect(run.tries).toBeGreaterThan(1);
  }, 120_000);

  it("does not let the file wait for ever: a lock five seconds, a client that vanished one minute", () => {
    const run = apply(small("do $$ begin raise exception 'lock % idle %', current_setting('lock_timeout'), current_setting('idle_in_transaction_session_timeout'); end $$;"));
    expect(run.cause).toContain("lock 5s idle 1min");
  }, 60_000);

  it.each([["40P01", 2], ["55P03", 1], ["57014", 1]])("once the file has begun, repeats only a deadlock and only once: %s", (code, tries) => {
    const run = apply(small(`do $$ begin raise exception 'forced' using errcode = '${code}'; end $$;`));
    expect(run).toMatchObject({ rc: 1, state: "desfeito", tries });
  }, 60_000);

  it("asks the server when the answer to the commit is lost, and says so when nobody knows", () => {
    const lost = apply(small("create table if not exists public.step_e (id int); revoke all on public.step_e from anon, authenticated;"), { answer: "grep -v 'ARCANEX fim'" });
    expect(lost).toMatchObject({ rc: 0, state: "gravado" });
    const silent = apply(small("select 1;"), { answer: "grep -v 'ARCANEX fim'", silent: true });
    expect(silent).toMatchObject({ rc: 4, state: "sem-resposta" });
  }, 120_000);

  it("a killed run whose psql is still alive cannot commit behind the next one", async () => {
    const slow = join(dir, "slow.sql");
    writeFileSync(slow, "create table public.step_orphan (id int); revoke all on public.step_orphan from anon, authenticated; select pg_sleep(6);\n");
    const child = spawn("bash", ["-c", script(slow)], { detached: true, stdio: "ignore" });
    kids.push(child);
    await until(() => sql("select count(*) from pg_stat_activity where application_name = 'arcanex-banco' and query like '%pg_sleep(6)%';") === "1", "the step is running");
    process.kill(child.pid!, "SIGKILL");
    expect(sql("select count(*) from pg_stat_activity where application_name = 'arcanex-banco';")).toBe("1");
    const run = apply(small("select 1;"));
    expect(run).toMatchObject({ rc: 0, state: "gravado", tries: 1 });
    await new Promise((r) => setTimeout(r, 7000));
    expect(sql("select to_regclass('public.step_orphan') is null;")).toBe("t");
  }, 120_000);

  it("a module that fails is suspended with its reason and the update goes in", () => {
    const run = apply(small(`insert into public.modulos_instalados (modulo, estado) values ('ouvidoria', 'ativo') on conflict (modulo) do update set estado = 'ativo';
      create or replace function public.fn_ouvidoria_provisionar() returns void language plpgsql security definer set search_path = public as $p$ begin raise exception 'forced'; end $p$;
      do $f$ begin perform public.fn_reaplicar_modulos_instalados(); end $f$;
      do $f$ begin perform public.fn_conferir_modulos_instalados(); end $f$;`));
    expect(run).toMatchObject({ rc: 0, state: "gravado" });
    expect(run.log).toContain("ARCANEX modulo ouvidoria|forced");
    expect(sql("select estado || '|' || motivo_suspensao from public.modulos_instalados where modulo = 'ouvidoria';")).toBe("suspenso|forced");
  }, 60_000);

  it("names a table of another owner that is not the product's, and goes on", () => {
    sql("create table public.step_theirs (id int); create table public.m_theirs (id int); revoke all on public.step_theirs, public.m_theirs from anon, authenticated; alter table public.step_theirs owner to inv_step_operator; alter table public.m_theirs owner to inv_step_operator;");
    try {
      const run = apply(small("create table if not exists contacts (id int);"), { user: "inv_step_applies" });
      expect(run).toMatchObject({ rc: 0, state: "gravado" });
      expect(run.warnings).toBe(["m_theirs", "step_theirs"].map((n) => `tabela de outra conta do banco, ficou como estava: ${n} (inv_step_operator)`).join("\n"));
    } finally {
      sql("drop table public.step_theirs, public.m_theirs;");
    }
  }, 60_000);

  // Skipped in silence, it would stay without the policies that everybody else counts on.
  it.each([["the product", "contacts"], ["a module", "ouvidoria_manifestacoes"], ["an extension", "m_step_pub_step_mod_item"]])(
    "stops, untouched, when a table of %s belongs to somebody else",
    (_whose, table) => {
      const manifest = { publisher: "step-pub", name: "step-mod", data: { mode: "declarado", objetos: [{ slug: "item", campos: [{ slug: "note", tipo: "texto" }] }] } };
      sql(`insert into public.extension_artifacts (sha256, byte_length, manifest, document) values (repeat('a', 64), 1, '${JSON.stringify(manifest)}', '{}') on conflict do nothing;
           select public.fn_modulo_dados_compilar(id) from public.extension_artifacts where sha256 = repeat('a', 64);
           alter table public.${table} owner to inv_step_operator;`);
      try {
        const before = picture();
        const run = apply("$PWD/supabase/baseline.sql", { user: "inv_step_applies" });
        expect(run).toMatchObject({ rc: 1, state: "desfeito", tries: 1 });
        expect(run.cause).toBe(`tabela do produto que pertence a outra conta do banco: ${table} (inv_step_operator)`);
        expect(picture()).toBe(before);
      } finally {
        sql(`alter table public.${table} owner to postgres;`);
      }
    },
    60_000,
  );

  it("a file that is missing or cut short is never taken for a baseline that went in", () => {
    expect(apply(join(dir, "none.sql"))).toMatchObject({ rc: 2, tries: 0 });
    const before = picture();
    const file = small("create table public.step_g (id int); revoke all on public.step_g from anon, authenticated;");
    const cut = spawnSync("bash", ["-c", script(file).replace("aplicar_banco ", `sed() { case "$*" in *"${file}"*) command sed "$@"; return 1 ;; *) command sed "$@" ;; esac; }; aplicar_banco `)], { encoding: "utf8" });
    expect(read(cut.stdout)).toMatchObject({ rc: 1, state: "desfeito", cause: `Falta o arquivo ${file}, ou não consigo lê-lo.` });
    expect(picture()).toBe(before);
  }, 60_000);
});
