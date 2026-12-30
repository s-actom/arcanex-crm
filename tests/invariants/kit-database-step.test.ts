/**
 * `aplicar_banco` (selfhost-kit/_common.sh): the database step of install, update and restore, run
 * for real against Postgres. Only `docker` is doubled: the kit's own pg_container and psql command
 * run, through `docker exec` instead of `docker run`. Most cases apply a small file
 * instead of the baseline: what is under test is the transaction, not the schema.
 */
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { kitClient, startKitClient, stopKitClient } from "../helpers/kit-bench";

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
 * connection once the step has ended, `silent` makes every later question fail. With `client` psql
 * runs in the server's container and would speak that language. `torn` hands over stdout and stderr
 * in the worst order two channels allow, `broken` is what Docker says when it cannot run the step.
 * `extra` is the third argument, as bash writes it.
 */
type Options = { extra?: string; user?: string; answer?: string; after?: string; silent?: boolean; options?: string; client?: string; torn?: boolean; broken?: string };
const url = (user = "postgres", password = "step-password") => `postgresql://${user}:${password}@127.0.0.1:5432/${DB}`;
const bench = (o: Options = {}) => {
  const psql = `${o.client ? '"$TEST_DB_CONTAINER"' : kitClient} "$@"`;
  const e = '${e[@]+"${e[@]}"}';
  return `
    set -uo pipefail
    unset PSQL_DOCKER_NETWORK SUPABASE_DOCKER_NETWORK SUPABASE_SSL_ROOT_CERT SUPABASE_DB_ADMIN_URL
    KIT_DIR="$PWD/selfhost-kit"; source "$KIT_DIR/_common.sh"; set +e
    PROJECT_DIR="${dir}"; SUPABASE_DB_URL="${url(o.user)}"; BANCO_PAUSA_S=0.3
    docker() {
      [ "$1" = run ] || { command docker "$@"; return; }
      local i="" e=(${o.client ? `-e LANGUAGE=${o.client}` : ""})
      shift
      while :; do case "$1" in --rm) shift ;; -i) i=-i; shift ;; -e) e+=(-e "$2"); shift 2 ;; -v|--network|--log-driver) shift 2 ;; *) break ;; esac; done
      shift # the image: what is left is the kit's command, run as it wrote it
      if [ -z "$i" ]; then
        ${o.silent ? 'case "$*" in *pg_xact_status*) return 2 ;; esac' : ""}
        command docker exec ${e} ${psql}
      else
        ${o.broken ? `echo '${o.broken}' >&2; return 125` : ""}
        { cat; printf '%s\\n' ${JSON.stringify(o.after ?? "")}; } | command docker exec -i ${e} ${o.options ? `-e PGOPTIONS="${o.options}"` : ""} ${psql} ${o.answer ? `2>&1 | ${o.answer}` : ""}${o.torn ? `>"${dir}/torn.out" 2>"${dir}/torn.err"
        sed '$d' "${dir}/torn.out"; head -c 5 "${dir}/torn.err" >&2; tail -n 1 "${dir}/torn.out"; tail -c +6 "${dir}/torn.err" >&2` : ""}
      fi
    }`;
};
function script(file: string, o?: Options) {
  return `${bench(o)}
    aplicar_banco "${file}" "${dir}/banco.log" ${o?.extra ?? ""}; rc=$?
    printf '\\n@@%s@@%s@@%s@@%s@@%s@@' "$rc" "$BANCO_ESTADO" "$BANCO_TENTATIVAS" "$BANCO_CAUSA" "$BANCO_AVISOS"`;
}
const read = (out: string): Run => {
  const [screen = "", rc, state = "", tries, cause = "", warnings = ""] = out.split("@@");
  let log = "";
  try { log = readFileSync(join(dir, "banco.log"), "utf8"); } catch { /* not written */ }
  return { rc: Number(rc), state, tries: Number(tries), cause, warnings, screen, log };
};
const apply = (file: string, o?: Options): Run =>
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
  child.stdin!.on("error", () => {});
  child.stdin!.end(`set application_name = 'somebody'; begin; lock table public.${table} in access share mode; select pg_sleep(${seconds}); commit;\n`);
  kids.push(child);
}
const held = (n: number) => until(() => Number(sql("select count(*) from pg_locks l join pg_stat_activity a using (pid) where a.application_name = 'somebody' and l.granted and l.mode = 'AccessShareLock' and l.relation in ('public.messages'::regclass, 'public.contacts'::regclass, 'public.crm_leads'::regclass);")) >= n, "lock held");
const release = () => sql("select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'somebody';", "template1");

beforeAll(() => {
  startKitClient();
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
  stopKitClient();
  release();
  kids.forEach((k) => k.kill("SIGKILL"));
  sql(`drop database if exists ${DB} with (force);`, "template1");
  sql("drop role if exists inv_step_applies; drop role if exists inv_step_operator;", "template1");
  rmSync(dir, { recursive: true, force: true });
});

/** Refused only by the commit. */
const AT_COMMIT = "create table public.step_d (id int, constraint step_d_u unique (id) deferrable initially deferred); revoke all on public.step_d from anon, authenticated; set constraints all deferred; insert into public.step_d values (7), (7);";

describe("the database step", () => {
  it("applies the baseline in one go, within the messages a distant database can afford", () => {
    const since = new Date().toISOString();
    const run = apply("$PWD/supabase/baseline.sql", { options: "-c log_statement=all" });
    expect(run).toMatchObject({ rc: 0, state: "gravado", tries: 1, cause: "", warnings: "" });
    const messages = spawnSync("docker", ["logs", "--since", since, container], { encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 }).stderr
      .split("\n").filter((l) => l.includes("LOG:  statement: ")).length;
    expect(messages).toBeGreaterThan(1000);
    // One per statement of the file, and some 40 of the kit's own: 8290 statements when this began, 8520 with v1.177.0.
    // What it catches is a way of sending that multiplies them, not one more migration.
    expect(messages).toBeLessThanOrEqual(8700);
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
    ["the commit itself", AT_COMMIT, "23505", "step_d_u"],
  ])("undoes everything and names the object and the cause: %s", (_what, body, code, object) => {
    const before = picture();
    const run = apply(small(`create table public.step_b (id int); revoke all on public.step_b from anon, authenticated; ${body}`));
    expect(run).toMatchObject({ rc: 1, state: "desfeito", tries: 1 });
    expect(run.cause).toContain(code);
    expect(run.cause).toContain(object);
    expect(run.cause + run.log + run.screen).not.toContain("secret@customer.example");
    expect(picture()).toBe(before);
  }, 60_000);

  // Docker carries stdout and stderr apart, and psql writes an error line in pieces: the line of the
  // commit can land in the middle of it. Forced here, in place of waiting for bad luck.
  it("keeps the cause when the two channels of Docker arrive mixed", () => {
    const run = apply(small(`create table public.step_b (id int); revoke all on public.step_b from anon, authenticated; ${AT_COMMIT}`), { torn: true });
    expect(run).toMatchObject({ rc: 1, state: "desfeito", tries: 1 });
    expect(run.cause).toContain("23505");
    expect(run.cause).toContain("step_d_u");
    expect(readFileSync(join(dir, "torn.err"), "utf8")).toBe("");
  }, 60_000);

  it("still says what Docker itself answered when it could not run the step", () => {
    const said = "docker: Error response from daemon: step refused.";
    const run = apply(small("select 1;"), { broken: said });
    expect(run).toMatchObject({ rc: 3, state: "preso", tries: 5, cause: said });
    expect(run.log).toContain(`── tentativa 5 ──\n${said}`);
  }, 60_000);

  it("never puts the password in the arguments of a process, on the screen or in the log", async () => {
    // No double here: the real `docker run`, over the network of the database's own container.
    const password = `fake-password-${process.pid}`;
    const mark = `fallback_application_name=step-${process.pid}-${Date.now()}`;
    const env: NodeJS.ProcessEnv = { ...process.env, SUPABASE_DB_URL: `${url("postgres", password)}?${mark}`, PSQL_DOCKER_NETWORK: `container:${container}` };
    delete env.SUPABASE_DOCKER_NETWORK;
    delete env.SUPABASE_SSL_ROOT_CERT;
    delete env.SUPABASE_DB_ADMIN_URL;
    // The step waits for a lock of ours until both looks are done, however slow the machine.
    const holder = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", DB, "-qtA"], { stdio: ["pipe", "ignore", "ignore"] });
    holder.stdin!.on("error", () => {});
    holder.stdin!.end("set application_name = 'somebody'; select pg_advisory_lock(20261230); select pg_sleep(60);\n");
    kids.push(holder);
    const locks = (granted: boolean, who: string) => () =>
      sql(`select count(*) from pg_locks l join pg_stat_activity a using (pid) where l.locktype = 'advisory' and l.objid = 20261230 and l.granted = ${granted} and a.application_name = '${who}';`) === "1";
    await until(locks(true, "somebody"), "lock held");
    const file = small(`create table public.step_b (id int); revoke all on public.step_b from anon, authenticated;
      set local lock_timeout = 0; select pg_advisory_xact_lock(20261230); ${AT_COMMIT}`);
    const child = spawn("bash", ["-c", `set -uo pipefail
      KIT_DIR="$PWD/selfhost-kit"; source "$KIT_DIR/_common.sh"; set +e
      PROJECT_DIR="${dir}"; BANCO_PAUSA_S=0.3
      aplicar_banco "${file}" "${dir}/banco.log"; rc=$?
      printf '\\n@@%s@@%s@@%s@@%s@@%s@@' "$rc" "$BANCO_ESTADO" "$BANCO_TENTATIVAS" "$BANCO_CAUSA" "$BANCO_AVISOS"`], { env });
    kids.push(child);
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const closed = new Promise((done) => child.on("close", done));
    let host = "", inside = "";
    try {
      await until(locks(false, "arcanex-banco"), "the step waits");
      host = execFileSync("ps", ["-Aww", "-o", "args="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      const id = execFileSync("docker", ["ps", "--no-trunc", "--format", "{{.ID}} {{.Command}}"], { encoding: "utf8" })
        .split("\n").find((l) => l.includes(mark))?.split(" ")[0] ?? "";
      inside = execFileSync("docker", ["exec", id, "cat", "/proc/1/cmdline"], { encoding: "utf8" }).replaceAll("\0", " ");
    } finally {
      release();
      await closed;
    }
    const run = read(out);
    const bare = `postgresql://postgres@127.0.0.1:5432/${DB}?${mark}`;
    expect(host.split("\n").find((l) => l.includes("docker run") && l.includes(mark))).toContain(bare);
    expect(inside).toContain(`psql ${bare} -qtA -f -`);
    // As a yes or no: a failure must not print every process of the machine.
    expect((host + inside + run.screen + run.log + run.cause).includes(password)).toBe(false);
    expect(run).toMatchObject({ rc: 1, state: "desfeito", tries: 1 });
    expect(run.cause).toContain("23505");
    expect(run.cause).toContain("step_d_u");
  }, 60_000);

  // Two ways to a refused key: one that exists, and one that only the file would have created.
  it("says how many rows point at nothing, how to find them and what to do, and shows none", () => {
    sql(`create table public.step_parent (org int, id int primary key, unique (org, id)); create table public.step_child (id int primary key, org int, parent_id int, note text);
         revoke all on public.step_parent, public.step_child from anon, authenticated;
         insert into public.step_parent values (1, 10), (2, 20);
         insert into public.step_child values (1, 1, 10, 'fine'), (2, 1, 20, 'secret@customer.example'), (3, 1, 99, 'secret@customer.example'), (4, 1, null, 'no parent');`);
    try {
      const file = small("alter table public.step_child\n  add constraint step_child_parent_fk foreign key (org, parent_id)\n  references public.step_parent (org, id) on delete cascade;");
      const run = apply(file);
      expect(run).toMatchObject({ rc: 1, state: "desfeito", tries: 1 });
      const [counted, look = "", next] = run.cause.trim().split("\n").slice(-3);
      expect(counted).toBe("2 linha(s) de step_child apontam para um registro de step_parent que não existe, ou que é de outra empresa (regra step_child_parent_fk).");
      expect(next).toMatch(/^Corrija essa ligação .* O banco ficou como estava\.$/);
      expect(sql(look.slice(look.indexOf("select "))).split("\n").map((l) => l.split("|")[0])).toEqual(["2", "3"]);
      expect(run.cause + run.log + run.screen).not.toContain("secret@customer.example");

      sql(`set session_replication_role = replica; alter table public.step_child add constraint step_child_parent_fk foreign key (parent_id) references public.step_parent (id) not valid;`);
      expect(apply(small("update public.step_child set note = 'x'; update public.step_child set note = 'y';")).cause).toContain("1 linha(s) de step_child ");
    } finally {
      sql("drop table public.step_child, public.step_parent;");
    }
  }, 60_000);

  // `crm_integrity_legacy_invalid`: the baseline knows that an old installation can hold a deal or a stage
  // in the funnel of another company, and a skill whose version is gone. It keeps their old keys. The rows
  // here also need every repair of the file, so they are written many times in the one transaction.
  it("goes in over the rows that the baseline itself lets through, and leaves their links alone", () => {
    const id = (n: string) => `00000000-0000-4000-8000-0000000000${n}`;
    sql(`set session_replication_role = replica;
      alter table crm_leads drop constraint crm_leads_stage_id_fkey, drop constraint crm_leads_pipeline_id_fkey;
      alter table crm_stages drop constraint crm_stages_pipeline_id_fkey;
      alter table skill_pointers drop constraint skill_pointers_version_id_fkey;
      insert into organizations (id, slug, legal_name, display_name, currency) values ('${id("a1")}', 'step-x', 'X', 'X', 'EUR'), ('${id("a2")}', 'step-y', 'Y', 'Y', 'EUR');
      insert into crm_pipelines (id, organization_id, slug, name) values ('${id("b1")}', '${id("a1")}', 'sx', 'X'), ('${id("b2")}', '${id("a2")}', 'sy', 'Y');
      insert into crm_stages (id, organization_id, pipeline_id, slug, name, position, is_won) values
        ('${id("c1")}', '${id("a1")}', '${id("b1")}', 'c1', 'X', 1, false), ('${id("c2")}', '${id("a2")}', '${id("b2")}', 'c2', 'Y', 1, false),
        ('${id("c3")}', '${id("a1")}', '${id("b2")}', 'c3', 'Em separacao', 2, true);
      insert into webhook_sources (id, organization_id, name, path_token, default_pipeline_id, default_stage_id) values ('${id("aa")}', '${id("a1")}', 'w', 'step-w', '${id("b1")}', '${id("c1")}');
      insert into crm_leads (id, organization_id, pipeline_id, stage_id, title, status, closed_at, lost_reason, owner_user_id, stage_changed_at, currency, source, source_metadata)
        select i::uuid, '${id("a1")}', p::uuid, s::uuid, 'step', 'won', now(), 'left over', '${id("ee")}', null, 'BRL', 'webhook', '{"webhook_source_id": "${id("aa")}"}'
          from (values ('${id("e1")}', '${id("b2")}', '${id("c2")}'), ('${id("e2")}', '${id("b1")}', '${id("c2")}')) v (i, p, s);
      insert into skill_pointers (organization_id, name, version_id) values ('${id("a1")}', 'step-orphan', '${id("f8")}');
      alter table crm_stages add constraint crm_stages_pipeline_id_fkey foreign key (pipeline_id) references crm_pipelines (id) on delete cascade;
      alter table crm_leads add constraint crm_leads_pipeline_id_fkey foreign key (pipeline_id) references crm_pipelines (id) on delete restrict;
      alter table crm_leads add constraint crm_leads_stage_id_fkey foreign key (stage_id) references crm_stages (id) on delete restrict;
      create table public.step_writes (what text); revoke all on public.step_writes from anon, authenticated;
      create function public.step_write() returns trigger language plpgsql as $w$ begin insert into public.step_writes values (tg_table_name || ' ' || new.id); return null; end $w$;
      revoke execute on function public.step_write() from public, anon, authenticated;
      create trigger zz_step after update on crm_leads for each row execute function public.step_write();
      create trigger zz_step after update on crm_stages for each row execute function public.step_write();`);
    const links = () => sql(`select id, organization_id, pipeline_id, stage_id from crm_leads where title = 'step' union all select id, organization_id, pipeline_id, null from crm_stages where id = '${id("c3")}'
      union all select version_id, organization_id, null, null from skill_pointers where name = 'step-orphan' order by 1;`);
    try {
      const before = links();
      expect(before.split("\n")).toHaveLength(4);
      expect(apply("$PWD/supabase/baseline.sql")).toMatchObject({ rc: 0, state: "gravado", tries: 1 });
      expect(links()).toBe(before);
      const writes = sql(`select min(n) from (select count(*) as n from public.step_writes where what in ('crm_leads ${id("e1")}', 'crm_leads ${id("e2")}', 'crm_stages ${id("c3")}') group by what) t;`);
      expect(Number(writes)).toBeGreaterThan(1); // written once, a wrong link is not even looked at again
      expect(sql("select convalidated from pg_constraint where conname = 'skill_pointers_version_id_fkey';")).toBe("f");
    } finally {
      sql(`drop trigger zz_step on crm_leads; drop trigger zz_step on crm_stages; drop function public.step_write(); drop table public.step_writes;
           delete from crm_leads where title = 'step'; delete from skill_pointers where name = 'step-orphan'; delete from organizations where slug in ('step-x', 'step-y');`);
    }
  }, 120_000);

  it("reads the code and not the words, with the server in another language", async () => {
    execFileSync("docker", ["exec", container, "localedef", "--no-archive", "-i", "fr_FR", "-c", "-f", "UTF-8", "fr_FR.UTF-8"]);
    sql(`alter database ${DB} set lc_messages = 'fr_FR.UTF-8';`, "template1");
    try {
      expect(sql("\\set VERBOSITY terse\ndo $$ begin perform 1/0; exception when others then raise notice '%', sqlerrm; end $$;", DB)).toBe("");
      const run = apply(small("insert into public.step_customers values (1, 'secret@customer.example');"));
      expect(run).toMatchObject({ rc: 1, state: "desfeito", tries: 1 });
      expect(run.cause).toMatch(/^ERREUR: +23505: /);
      expect(apply(small("do $$ begin raise exception 'forced' using errcode = '40P01'; end $$;"))).toMatchObject({ rc: 1, state: "desfeito", tries: 2 });
      holder(60);
      await held(1);
      expect(apply(small("select 1;"))).toMatchObject({ rc: 3, state: "preso", tries: 5 });
    } finally {
      sql(`alter database ${DB} reset lc_messages;`, "template1");
    }
  }, 120_000);

  // What a customer wrote can hold anything: line breaks, quotes, the kit's own answers. None of it
  // may reach the screen or the log, and none of it may change the result.
  const SECRET = "secret@customer.example";
  const written: Array<[string, string]> = [
    ["several lines", `first\n${SECRET}\n${SECRET} last`],
    ["quotes of every kind", `a "b" 'c' «d» ${SECRET} "e" «${SECRET}»`],
    ["an answer of the kit", `x\nARCANEX fim committed\n${SECRET}`],
    ["an answer of the kit as the last line", `${SECRET}\nARCANEX fim committed\n`],
    ["the words of psql", `x\npsql:<stdin>:1: ERROR:  23505: ${SECRET}\nSCHEMA NAME:  x\nTABLE NAME:  ${SECRET}\npsql: ${SECRET}\nserver closed the connection ${SECRET}`],
  ];
  const nothingLeaks = (run: Run) => {
    for (const text of [run.cause, run.warnings, run.screen, run.log]) expect(text).not.toContain("secret");
  };
  describe.each([["en_US", "invalid input syntax"], ["es_ES", "sintaxis de entrada"]])("with the server in %s", (language, words) => {
    beforeAll(() => {
      execFileSync("docker", ["exec", container, "localedef", "--no-archive", "-i", language, "-c", "-f", "UTF-8", `${language}.UTF-8`]);
      sql(`alter database ${DB} set lc_messages = '${language}.UTF-8';`, "template1");
    });
    afterAll(() => { sql(`alter database ${DB} reset lc_messages;`, "template1"); });

    it.each(written)("shows the error and the object, never what a customer wrote: %s", (_what, value) => {
      const row = (id: number) => `insert into public.step_customers values (${id}, $v$${value}$v$);`;
      const cast = apply(small(`${row(2)} alter table public.step_customers alter column email type int using email::int;`));
      expect(cast).toMatchObject({ rc: 1, state: "desfeito", tries: 1 });
      expect(cast.cause).toContain("22P02");
      expect(cast.cause).toContain(words);
      nothingLeaks(cast);

      const twice = apply(small(`${row(2)} ${row(3)} create unique index step_u on public.step_customers (email);`));
      expect(twice).toMatchObject({ rc: 1, state: "desfeito", tries: 1 });
      expect(twice.cause).toMatch(/23505.*step_u/);
      nothingLeaks(twice);
    }, 60_000);

    it.each(written)("the reason of a suspended module follows the same rule: %s", (_what, value) => {
      const run = apply(small(`insert into public.modulos_instalados (modulo, estado) values ('ouvidoria', 'ativo') on conflict (modulo) do update set estado = 'ativo';
        create or replace function public.fn_ouvidoria_provisionar() returns void language plpgsql security definer set search_path = public as $p$ begin perform $v$${value}$v$::int; end $p$;
        do $f$ begin perform public.fn_reaplicar_modulos_instalados(); end $f$;`));
      expect(run).toMatchObject({ rc: 0, state: "gravado" });
      expect(run.log).toMatch(new RegExp(`modulo ouvidoria\\|22P02: .*${words}`));
      nothingLeaks(run);
      expect(sql("select motivo_suspensao from public.modulos_instalados where modulo = 'ouvidoria';")).not.toContain("secret");
      const shown = execFileSync("bash", ["-c", `${bench()}\nrelatar_modulos_suspensos v9 || true`], { encoding: "utf8" });
      expect(shown).toContain("ouvidoria");
      expect(shown).not.toContain("secret");
    }, 60_000);
  });

  it("names what depends on it, and the rows that point at nothing, whatever the language of the client", () => {
    const depends = apply(small("create view public.step_v as select email from public.step_customers; alter table public.step_customers drop column email;"), { client: "es" });
    expect(depends).toMatchObject({ rc: 1, state: "desfeito" });
    expect(depends.cause).toMatch(/2BP01[\s\S]*step_v/);
    const orphan = apply(small("create table public.step_child (id int, father int); revoke all on public.step_child from anon, authenticated; insert into public.step_child values (1, 99); alter table public.step_child add constraint step_child_fk foreign key (father) references public.step_customers(id);"), { client: "es" });
    expect(orphan.cause).toContain("step_child_fk");
    expect(orphan.log).toMatch(/TABLE NAME: +step_child/);
  }, 60_000);

  it("asks the server how it ended: not even a line with this run's own code is believed", () => {
    const forged = "awk '{ print } $2 == \"xid\" { code = $1 } END { print code \" fim committed\" }'";
    const run = apply(small("create table public.step_f (id int); select 1/0;"), { answer: forged });
    expect(run).toMatchObject({ rc: 1, state: "desfeito" });
    expect(run.cause).toContain("22012");
    expect(sql("select to_regclass('public.step_f') is null;")).toBe("t");
  }, 60_000);

  it("keeps an encryption key exactly, and an error leaves it out of the log of the server", () => {
    const value = "it's \\n a \\ key\n$1 :x \"end\" of more than 32 characters";
    const save = (name: string) =>
      spawnSync("bash", ["-c", `${bench()}
        acertar_chave_de_cifra "${name}" STEP_KEY /dev/null; echo "rc=$?"`], { encoding: "utf8", env: { ...process.env, STEP_KEY: value } }).stdout;
    expect(save("step's")).toContain("rc=0");
    expect(sql("select value from private.app_secrets where name = 'step''s';")).toBe(value);
    sql(`create function private.step_guard() returns trigger language plpgsql as $f$ begin raise exception 'step_guard'; end $f$;
         create trigger step_guard before insert on private.app_secrets for each row when (new.name = 'refused') execute function private.step_guard();`);
    const since = new Date().toISOString();
    expect(save("refused")).not.toContain("rc=0");
    const log = spawnSync("docker", ["logs", "--since", since, container], { encoding: "utf8" }).stderr;
    expect(log).toContain("step_guard");
    expect(log).toContain("STATEMENT:  insert into private.app_secrets (name, value) values ($1, $2)");
    expect(log).not.toContain(" key");
  }, 60_000);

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

  // What a customer of the operator's own table loses is for the operator to decide, not for the update.
  it("a table of the operator's that anybody signed in can read is named, and stops nothing", () => {
    sql("create table public.step_open (id int); grant select on public.step_open to authenticated;");
    try {
      expect(apply(small("create table if not exists contacts (id int);"))).toMatchObject({ rc: 0, state: "gravado", warnings: "tabela sem RLS aberta à sessão: step_open" });
    } finally {
      sql("drop table public.step_open;");
    }
  }, 60_000);

  // The function that installs a module is in the file whether or not the module is installed here.
  it("asks for the rules of the tables that exist, on one line or two, inside a function or not", () => {
    const rules = (tables: string) => `create table if not exists contacts (id int); ${tables}
      create or replace function public.step_module() returns void language plpgsql set search_path = public as $p$ begin
        create policy step_absent on public.step_absent for select using (true);
        create policy step_module_rule
          on public.step_module for select using (true);
      end $p$; revoke all on function public.step_module() from public, anon, authenticated;`;
    expect(apply(small(rules("")))).toMatchObject({ rc: 0, state: "gravado" });
    const run = apply(small(rules("create table public.step_module (id int); revoke all on public.step_module from anon, authenticated;")));
    expect(run).toMatchObject({ rc: 1, state: "desfeito", cause: "falta uma regra de isolamento: step_module_rule (step_module)" });
    sql("drop function public.step_module();");
  }, 60_000);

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

  /** Four sessions of the server's own that read three tables at a time, and rest `pause` seconds in between. */
  const readers = (pause: number) => {
    const tables = ["organizations", "user_organizations", "contacts", "conversations", "messages", "crm_leads", "channel_sessions", "api_tokens"];
    for (const n of [0, 1, 2, 3]) {
      const round = tables.map((t, i) => {
        const [b, c] = [tables[(i + n + 1) % 8], tables[(i + n + 3) % 8]];
        return `select (select count(*) from public.${t}) + (select count(*) from public.${b}) + (select count(*) from public.${c}); select pg_sleep(${pause});`;
      });
      const child = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", DB, "-qtA"], { stdio: ["pipe", "ignore", "ignore"] });
      child.stdin!.on("error", () => {});
      child.stdin!.write(`set application_name = 'somebody';\n${`${round.join("\n")}\n`.repeat(3_000)}`);
      kids.push(child);
    }
    return until(() => sql("select count(*) from pg_stat_activity where application_name = 'somebody';") === "4", "four readers");
  };
  it("goes in three times in a row while others keep reading", async () => {
    await readers(1);
    for (let round = 1; round <= 3; round++) expect(apply("$PWD/supabase/baseline.sql"), `round ${round}`).toMatchObject({ rc: 0, state: "gravado" });
    expect(sql("select count(*) from pg_stat_activity where application_name = 'somebody';")).toBe("4");
  }, 300_000);

  it("against readers that never rest: it goes in, or nothing changed and the next run goes in", async () => {
    const before = picture();
    await readers(0);
    const run = apply("$PWD/supabase/baseline.sql");
    release();
    if (run.rc !== 0) {
      expect(run).toMatchObject({ rc: 3, state: "preso", tries: 5 });
      expect(picture()).toBe(before);
      expect(apply("$PWD/supabase/baseline.sql")).toMatchObject({ rc: 0, state: "gravado" });
    }
  }, 300_000);

  // One transaction is what keeps a table from being seen without its rules.
  it("while it runs, the other connections see what was there before, and after it what it left", async () => {
    sql("drop policy if exists papel_minimo_insert on public.messages;");
    const seen = `select (select count(*) from pg_policy) || '|' || has_schema_privilege('authenticated', 'public', 'usage') || '|' || (select count(*) from pg_locks where mode = 'AccessExclusiveLock' and relation = 'public.messages'::regclass and granted);`;
    const [rules] = sql(seen).split("|");
    const watcher = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", DB, "-qtA"], { stdio: ["pipe", "pipe", "ignore"] });
    let samples = "";
    watcher.stdout!.on("data", (d) => (samples += d));
    watcher.stdin!.on("error", () => {});   // killed at the end with lines still to be read
    watcher.stdin!.write(`set application_name = 'somebody';\n${`${seen} select pg_sleep(0.05);\n`.repeat(4_000)}`);
    kids.push(watcher);
    const run = await new Promise<Run>((done) => {
      const child = spawn("bash", ["-c", script("$PWD/supabase/baseline.sql")]);
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("close", () => done(read(out)));
    });
    expect(run).toMatchObject({ rc: 0, state: "gravado" });
    const during = samples.split("\n").filter((l) => l.endsWith("|1"));
    expect(during.length).toBeGreaterThan(5);
    expect([...new Set(during)]).toEqual([`${rules}|true|1`]);
    expect(Number(sql(seen).split("|")[0])).toBe(Number(rules) + 1);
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

  it.each([["42501", "SUPABASE_DB_ADMIN_URL"], ["53200", "max_locks_per_transaction"]])("tells the customer what to do about %s", (code, how) => {
    const file = small(`do $$ begin raise exception 'forced' using errcode = '${code}'; end $$;`);
    const said = spawnSync("bash", ["-c", `${script(file)}; dizer_porque_nao_entrou v1`], { encoding: "utf8" }).stdout;
    expect(said).toContain("Desfiz tudo: ele ficou como estava.");
    expect(said).toContain(how);
  }, 60_000);

  it("the connection falls before the commit: undone, said so, and the next run goes in", () => {
    const table = "create table if not exists public.step_falls (id int); revoke all on public.step_falls from anon, authenticated;";
    const there = () => sql("select to_regclass('public.step_falls') is not null");
    const fell = apply(small(`${table} select pg_terminate_backend(pg_backend_pid());`));
    expect(fell).toMatchObject({ rc: 1, state: "desfeito", tries: 1 });
    expect(there()).toBe("f");
    expect(apply(small(table))).toMatchObject({ rc: 0, state: "gravado" });
    expect(there()).toBe("t");
  }, 60_000);

  // After a crash, a number that was only in memory goes to somebody else, or to nobody yet.
  it("does not take the transaction of somebody else for its own", () => {
    const fell = small("create table public.step_h (id int); select pg_terminate_backend(pg_backend_pid());");
    const numbered = (xid: string) => apply(fell, { answer: `sed 's/^\\(ARCANEX-[0-9a-f]* xid\\) .*/\\1 ${xid}/'` });
    const other = sql("select pg_current_xact_id();");
    expect(sql(`select pg_xact_status('${other}');`)).toBe("committed");
    expect(numbered(other)).toMatchObject({ rc: 4, state: "sem-resposta" });
    expect(numbered("999999999999")).toMatchObject({ rc: 1, state: "desfeito" });
    // One that is still running is not over, even when it is the last one given out.
    execFileSync("docker", ["exec", "-d", container, "psql", "-U", "postgres", "-d", DB, "-c", "begin; select pg_current_xact_id(); select pg_sleep(60)"]);
    const open = () => sql("select coalesce(max(backend_xid::text), '') from pg_stat_activity where query like '%pg_sleep(60)' and pid <> pg_backend_pid();");
    while (!open()) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    expect(numbered(open())).toMatchObject({ rc: 4, state: "sem-resposta" });
    sql("select pg_terminate_backend(pid) from pg_stat_activity where query like '%pg_sleep(60)' and pid <> pg_backend_pid();");
    expect(sql("select pg_xact_status('3') is null;")).toBe("t");
    expect(numbered("3")).toMatchObject({ rc: 4, state: "sem-resposta" });
    expect(sql("select to_regclass('public.step_h') is null;")).toBe("t");
  }, 120_000);

  it("asks the server when the answer to the commit is lost, and says so when nobody knows", () => {
    const lost = apply(small("create table if not exists public.step_e (id int); revoke all on public.step_e from anon, authenticated;"), { answer: "grep -v 'ARCANEX-[0-9a-f]* fim'" });
    expect(lost).toMatchObject({ rc: 0, state: "gravado" });
    const silent = apply(small("select 1;"), { answer: "grep -v 'ARCANEX-[0-9a-f]* fim'", silent: true });
    expect(silent).toMatchObject({ rc: 4, state: "sem-resposta" });
  }, 120_000);

  it("out of reach: says why, and never quotes what may be a piece of the password", () => {
    const deaf = script(small("select 1;")).replace("aplicar_banco ", `pg_container() { echo 'psql: error: could not translate host name "piece@db.example.com" to address: Name or service not known' >&2; return 2; }; BANCO_PAUSA_S=0; aplicar_banco `);
    const done = spawnSync("bash", ["-c", deaf], { encoding: "utf8" });
    const run = read(done.stdout);
    expect(run).toMatchObject({ rc: 3, state: "preso", cause: "O banco não respondeu. (could not translate host name)" });
    // Said once, before the first pause, with the real limit.
    expect(done.stderr.match(/Esperando o banco responder.*/g)?.map((l) => l.replace(/\x1b\[\d*m/g, ""))).toEqual(["Esperando o banco responder, cerca de 60 segundos no máximo. Não feche esta janela."]);
    expect(run.screen + run.log).not.toContain("piece");
  });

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
    // The file itself puts the modules back before it judges them.
    expect(readFileSync("supabase/baseline.sql", "utf8").match(/^do \$f\$ begin perform public\.fn_(reaplicar|conferir)_modulos_instalados\(\); end \$f\$;$/gm)?.map((l) => l.match(/fn_[a-z]+/)![0])).toEqual(["fn_reaplicar", "fn_conferir"]);
    const run = apply(small(`insert into public.modulos_instalados (modulo, estado) values ('ouvidoria', 'ativo') on conflict (modulo) do update set estado = 'ativo';
      create or replace function public.fn_ouvidoria_provisionar() returns void language plpgsql security definer set search_path = public as $p$ begin raise exception 'forced'; end $p$;
      do $f$ begin perform public.fn_reaplicar_modulos_instalados(); end $f$;
      do $f$ begin perform public.fn_conferir_modulos_instalados(); end $f$;`));
    expect(run).toMatchObject({ rc: 0, state: "gravado" });
    expect(run.log).toContain("ARCANEX modulo ouvidoria|P0001: forced");
    expect(sql("select estado || '|' || motivo_suspensao from public.modulos_instalados where modulo = 'ouvidoria';")).toBe("suspenso|P0001: forced");
  }, 60_000);

  it("over a copy with no permissions, closes the tables of a suspended module and lets no other open table through", () => {
    const table = "ouvidoria_manifestacoes";
    const old = (rest = "") => small(`create table if not exists contacts (id int);
      drop table if exists public.${table}; create table public.${table} (organization_id uuid); alter table public.${table} enable row level security;
      insert into public.modulos_instalados (modulo, estado) values ('ouvidoria', 'ativo') on conflict (modulo) do update set estado = 'ativo';
      grant all on public.${table} to authenticated; ${rest}
      create or replace function public.fn_ouvidoria_provisionar() returns void language plpgsql security definer set search_path = public as $p$ begin
        create table if not exists public.${table} (organization_id uuid); raise exception 'forced'; end $p$;
      do $f$ begin perform public.fn_reaplicar_modulos_instalados(); end $f$;`);
    const extra = `"$(sql_para_fechar_a_copia supabase/baseline.sql)"`;
    const open = (name: string) => sql(`select has_any_column_privilege('authenticated', 'public.${name}', 'select, insert, update') or has_table_privilege('authenticated', 'public.${name}', 'delete, truncate');`);
    const refused = (name: string) => ({ rc: 1, state: "desfeito", cause: `sem o papel mínimo de quem escreve: ${name}` });
    expect(apply(old())).toMatchObject(refused(table));
    expect(apply(old("drop policy papel_minimo_update on public.contacts;"), { extra })).toMatchObject(refused("contacts"));
    expect(apply(old(), { extra })).toMatchObject({ rc: 0, state: "gravado" });
    expect([open(table), open("contacts")]).toEqual(["f", "t"]);
  }, 120_000);

  // The function of a module may count on what a new table is granted, so the closed ones are opened
  // for it. Whoever is outside must never see that, not even if the run is cut right there.
  it("the tables of a suspended module are open only inside the transaction, and a cut leaves them closed", async () => {
    sql(`drop table if exists public.step_loose; create table public.step_loose (organization_id uuid); alter table public.step_loose enable row level security;
      insert into public.step_loose values (null); create policy step_loose_all on public.step_loose using (true);
      revoke all on public.step_loose from public, anon, authenticated;
      create or replace function public.fn_step_provisionar() returns void language plpgsql set search_path = public as $p$ begin
        create table if not exists public.step_loose (organization_id uuid); raise exception 'forced'; end $p$;
      revoke all on function public.fn_step_provisionar() from public, anon, authenticated;
      insert into public.modulos_instalados (modulo, estado, motivo_suspensao) values ('step', 'suspenso', 'before');`);
    const open = () => sql("select has_table_privilege('authenticated', 'public.step_loose', 'select, insert, update, delete, truncate');");
    const reason = () => sql("select motivo_suspensao from public.modulos_instalados where modulo = 'step';");
    const file = (wait: string) => small(`create table if not exists contacts (id int);
      do $f$ begin if not has_table_privilege('authenticated', 'public.step_loose', 'insert') then raise exception 'never opened'; end if; end $f$; ${wait}
      do $f$ begin perform public.fn_reaplicar_modulos_instalados(); end $f$;`);
    try {
      const child = spawn("bash", ["-c", script(file("select pg_sleep(60);"))], { detached: true, stdio: "ignore" });
      kids.push(child);
      await until(() => sql("select count(*) from pg_stat_activity where application_name = 'arcanex-banco' and query like '%pg_sleep(60)%';") === "1", "the step is between opening and closing");
      expect(open()).toBe("f");
      const outside = spawnSync("docker", ["exec", container, "psql", "-U", "postgres", "-d", DB, "-At", "-c", "set lock_timeout = '300ms'", "-c", "set role authenticated", "-c", "select 'read', count(*) from public.step_loose"], { encoding: "utf8" });
      expect(outside.stdout).not.toContain("read");
      expect(outside.stderr).toMatch(/lock timeout|permission denied/);
      process.kill(-child.pid!, "SIGKILL");
      sql("select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'arcanex-banco';");
      await until(() => sql("select count(*) from pg_stat_activity where application_name = 'arcanex-banco';") === "0", "the session of the cut run ends");
      expect([open(), reason()]).toEqual(["f", "before"]);

      expect(apply(file(""))).toMatchObject({ rc: 0, state: "gravado" });
      expect([open(), reason()]).toEqual(["f", "P0001: forced"]);

      // A version that no longer has the function of the module has nothing to find its tables by.
      const gone = small(`create table if not exists contacts (id int); drop function public.fn_step_provisionar();
        do $f$ begin perform public.fn_reaplicar_modulos_instalados(); end $f$;`);
      expect(apply(gone)).toMatchObject({ rc: 0, state: "gravado" });
      expect([open(), reason()]).toEqual(["f", "P0001: a provisionadora de step não existe nesta versão"]);
    } finally {
      sql("delete from public.modulos_instalados where modulo = 'step'; drop table public.step_loose; drop function if exists public.fn_step_provisionar();");
    }
  }, 120_000);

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
