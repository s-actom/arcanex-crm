/**
 * The whole update.sh, forward and back, from the published version and from this one, cut at every
 * step. See tests/helpers/kit-bench.ts for what is real and what is a double.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { database, Installation, installModules, modules, moduleTables, oldSchema, picture, psql, renameColumns, type Run } from "../helpers/kit-bench";

const DB = "kit_e2e";
const DB_OLD = "kit_e2e_old";
const DB_NEW = "kit_e2e_new";
const FINISH = "";
const GIVE_UP = "--to v0.8.0 --force";
/** Somebody turned the scheduler off by hand before the update. */
const BEFORE = ["app 0.8.0", "caddy 0.8.0", "supabase-rest", "waha 0.8.0", "worker 0.8.0"];
const all = (version: string) => ["app", "caddy", "scheduler", "waha", "worker"].map((s) => `${s} ${version}`).concat("supabase-rest").sort();

let kit: Installation;
let oldPicture = "";
let newPicture = "";
const oldDatabase = () => database(DB, DB_OLD);
const newDatabase = () => database(DB, DB_NEW);
const installed = (tag: string) => kit.installed(tag, { scheduler: "exited" });
const organizations = () => psql(DB, "select count(*) from public.organizations where slug like 'kit-%'");
/** The three rules that the published version needs and this one closes: two here, and the stored answers below. */
const openRules = () =>
  psql(
    DB,
    `select has_column_privilege('authenticated', 'public.catalog_products', 'custo_cents', 'select') || ',' ||
       (select pg_get_expr(polwithcheck, polrelid) like '%starts_with%' from pg_policy where polrelid = 'public.messages'::regclass and polname = 'papel_minimo_insert')`,
  );
/** Stored answers: what a session may do, and the rules that hold it to its own company. */
const storedAnswers = () =>
  psql(
    DB,
    `select (select string_agg(p, ',') from unnest(array['select', 'insert', 'update', 'delete']) p where has_table_privilege('authenticated', 'public.idempotency_keys', p))
       || '|' || (select string_agg(polname, ',' order by polname) from pg_policy where polrelid = 'public.idempotency_keys'::regclass)`,
  );
/** What migration 9850 leaves, and applies again with every baseline that brings it. */
const CLOSE_ANSWERS = `do $$ declare p record; begin for p in select policyname from pg_policies where schemaname = 'public' and tablename = 'idempotency_keys'
  loop execute format('drop policy %I on public.idempotency_keys', p.policyname); end loop; end $$;
  revoke all on public.idempotency_keys from public, anon, authenticated;`;
const ok = (run: Run, status = 0) => expect(run.status, run.out).toBe(status);
const clean = (run: Run) => {
  expect(run.out).not.toMatch(/unbound variable|command not found|syntax error|comando não encontrado/);
  expect(kit.record()).toBe("");
  expect(kit.dirty()).toBe("");
};

/** Functions (name, argument names, defaults, returned columns) and columns a version of the app can ask for. */
const surface = (db: string) => {
  const rows = psql(
    db,
    "select json_build_object('name', p.proname, 'args', coalesce(array(select a.n from unnest(p.proargnames, coalesce(p.proargmodes, array_fill('i'::\"char\", array[p.pronargs]))) a(n, m) where a.m in ('i','b','v')), '{}'), " +
      "'defaults', p.pronargdefaults, 'returns', coalesce((select array_agg(a.n) from unnest(p.proargnames, p.proargmodes) a(n, m) where a.m in ('o','t')), array[pg_get_function_result(p.oid)])) " +
      "from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f'",
  );
  const columns = psql(db, "select table_name || '.' || column_name from information_schema.columns where table_schema='public'");
  return {
    columns: columns.split("\n"),
    functions: rows.split("\n").map((l) => JSON.parse(l) as { name: string; args: string[]; defaults: number; returns: string[] }),
  };
};
/** What a caller of `before` can no longer ask of `after`. */
function missing(before: ReturnType<typeof surface>, after: ReturnType<typeof surface>) {
  const columns = new Set(after.columns);
  const functions = before.functions.filter(
    (f) =>
      !after.functions.some(
        (g) =>
          g.name === f.name &&
          f.args.every((a) => g.args.includes(a)) &&
          g.args.length - f.args.length <= g.defaults &&
          f.returns.every((r) => g.returns.includes(r)),
      ),
  );
  return [...before.columns.filter((c) => !columns.has(c)), ...functions.map((f) => `${f.name}(${f.args.join(", ")})`)];
}
const requiredColumns = (db: string) =>
  psql(
    db,
    "select table_name || '.' || column_name from information_schema.columns where table_schema='public' and is_nullable='NO' and column_default is null and is_generated='NEVER' and is_identity='NO'",
  ).split("\n");

beforeAll(async () => {
  kit = new Installation(DB);
  oldSchema(DB_OLD, kit);
  psql(DB_OLD, "insert into public.organizations (slug, legal_name, display_name) values ('kit-a', 'A', 'A'), ('kit-b', 'B', 'B')");
  psql("postgres", `drop role if exists kit_applies; drop role if exists kit_operator; create role kit_applies login createrole;
    grant postgres to kit_applies; grant authenticated to kit_applies with admin option; create role kit_operator;`);
  database(DB_NEW, DB_OLD);
  psql(DB_NEW, readFileSync("supabase/baseline.sql", "utf8"));
  [oldPicture, newPicture] = [picture(DB_OLD), picture(DB_NEW)];
  expect(newPicture).not.toBe(oldPicture);
}, 600_000);
afterAll(() => {
  for (const name of [DB, DB_OLD, DB_NEW]) psql("postgres", `drop database if exists ${name} with (force);`);
  psql("postgres", "drop role if exists kit_applies; drop role if exists kit_operator;");
  kit.remove();
});

describe("the whole update.sh", () => {
  it("published version forward: the new kit takes over and the panel hears every step", async () => {
    oldDatabase();
    installed("v0.8.0");
    const run = await kit.update("--to v0.9.0", { ARCANEX_AGENT_REPORT: "1", ARCANEX_AGENT_REPORT_CMD: "report() { echo \"@@$1\"; }; report" });
    ok(run);
    clean(run);
    expect(run.out.match(/@@\w+/g)).toEqual(["@@backup", "@@codigo", "@@banco"]);
    expect(kit.version()).toBe("v0.9.0");
    expect(kit.running()).toEqual(all("0.9.0"));
    expect(kit.file(".update-de-onde-vim").trim()).toBe("v0.8.0");
    expect(organizations()).toBe("2");
    expect(picture(DB)).toBe(newPicture);
  }, 600_000);

  // C8. Each line is one state of the disk, the database and the containers at the moment of the cut.
  const steps: Array<[string, Record<string, string>, { stage: string; database: "old" | "new"; stopped: boolean }]> = [
    ["the code is new, nothing stopped yet", { CUT: "compose * pull*" }, { stage: "codigo", database: "old", stopped: false }],
    ["WAHA is already the one of this version, the CRM still on", { CUT: "compose * up -d --no-deps waha", CUT_WHEN: "after" }, { stage: "codigo", database: "old", stopped: false }],
    ["recorded, about to stop the CRM", { CUT: "compose * stop app*" }, { stage: "banco", database: "old", stopped: true }],
    ["the database step is running and outlives the script", { CUT: "* -qtA -f -*", CUT_WHEN: "alive" }, { stage: "banco", database: "old", stopped: true }],
    ["the database went in and nobody read the answer", { CUT: "* -qtA -f -*", CUT_WHEN: "after" }, { stage: "banco", database: "new", stopped: true }],
    ["the .env names the new images, nothing started", { CUT: "compose * up -d" }, { stage: "imagens", database: "new", stopped: true }],
    ["the new app started, its health unknown", { CUT: "compose * exec *health*" }, { stage: "imagens", database: "new", stopped: true }],
  ];
  describe.each(steps)("cut when %s", (_name, cut, at) => {
    const cutThere = async () => {
      oldDatabase();
      installed("v0.8.0");
      const run = await kit.update("--to v0.9.0", cut);
      expect(run.signal, run.out).toBe("SIGKILL");
      expect(kit.record()).toContain(`etapa=${at.stage}`);
      expect(kit.record()).toContain("servicos=app caddy waha worker");
      expect(kit.version()).toBe("v0.9.0");
    };

    it("the same command finishes it", async () => {
      await cutThere();
      const run = await kit.update(FINISH);
      ok(run);
      clean(run);
      expect(run.out).toContain("Continuo daí.");
      expect(kit.version()).toBe("v0.9.0");
      expect(kit.running()).toEqual(all("0.9.0"));
      expect(kit.file(".update-de-onde-vim").trim()).toBe("v0.8.0");
      expect(picture(DB)).toBe(newPicture);
      expect(organizations()).toBe("2");
    }, 600_000);

    it("giving up goes back, and only what was running comes back", async () => {
      await cutThere();
      const run = await kit.update(GIVE_UP);
      ok(run);
      clean(run);
      expect(kit.version()).toBe("v0.8.0");
      expect(kit.env("APP_IMAGE")).toMatch(/:0\.8\.0$/);
      expect(kit.running()).toEqual(BEFORE);
      if (!at.stopped) expect(kit.calls()).not.toMatch(/^compose .* stop /m);
      if (at.database === "new") expect(openRules()).toBe("true,true");
      else if (!at.stopped) expect(picture(DB)).toBe(oldPicture);
      expect(organizations()).toBe("2");
    }, 600_000);
  });

  it("back to the published version: code and images only, its rules open, and the next update closes them", async () => {
    newDatabase();
    installed("v0.9.0");
    psql(DB, CLOSE_ANSWERS);
    expect(openRules()).toBe("false,false");
    expect(storedAnswers()).toBe("");
    const back = await kit.update(GIVE_UP);
    ok(back);
    clean(back);
    expect(kit.version()).toBe("v0.8.0");
    expect(kit.running()).toEqual(BEFORE);
    expect(back.out).toContain("Três regras do banco ficam como a v0.8.0 precisa");
    expect(back.out).toContain("a resposta guardada de cada pedido fica ao alcance de qualquer pessoa da mesma empresa");
    expect(back.out).toContain("Os dados não mudaram.");
    expect(kit.calls()).not.toContain("-qtA -f -");
    expect(openRules()).toBe("true,true");
    expect(storedAnswers()).toBe("select,insert,update|idempotency_platform_creation_server_only,idempotency_tenant,support_write_insert,support_write_update");

    const again = await kit.update("--to v0.9.0");
    ok(again);
    clean(again);
    expect(openRules()).toBe("false,false");
    expect(picture(DB)).toBe(newPicture);
    expect(kit.running()).toEqual(all("0.9.0"));
  }, 900_000);

  // Every table, index and policy that is touched keeps a place in the server until the commit.
  describe("a server without places for the whole change", () => {
    // What Postgres answers, in the middle of the file, when it runs out.
    const NO_PLACES = `create or replace function public.kit_no_places() returns event_trigger language plpgsql as $f$
      begin if current_setting('application_name') = 'arcanex-banco' then raise exception 'out of shared memory' using errcode = '53200'; end if; end $f$;
      drop event trigger if exists kit_no_places; create event trigger kit_no_places on ddl_command_start when tag in ('CREATE POLICY') execute function public.kit_no_places();`;
    it.each([
      ["a project of the cloud", "postgresql://postgres.abcdefghijklmnopqrst:p@ss@aws-0-eu-west-1.pooler.supabase.com:5432/postgres", "supabase postgres-config update --remote=abcdefghijklmnopqrst --experimental --config max_locks_per_transaction=256"],
      ["a database of the customer", "postgresql://crm:p@ss@db.example.test:5432/crm", "alter system set max_locks_per_transaction = 256;"],
    ])("%s: all undone, the CRM that ran is back, and the screen says what to change", async (_name, url, how) => {
      oldDatabase();
      installed("v0.8.0");
      kit.answers({ SUPABASE_DB_URL: url });
      const before = picture(DB);
      const run = await kit.update("--to v0.9.0", { BEFORE_APPLY: NO_PLACES });
      expect(run.status, run.out).not.toBe(0);
      clean(run);
      expect(run.out).toContain("Desfiz tudo: ele ficou como estava.");
      expect(run.out).toContain("Aumente max_locks_per_transaction para 256");
      expect(run.out).toContain(how);
      expect(run.out).not.toContain("p@ss");
      expect(kit.version()).toBe("v0.8.0");
      expect(kit.running()).toEqual(BEFORE);
      psql(DB, "drop event trigger kit_no_places; drop function public.kit_no_places();");
      expect(picture(DB)).toBe(before);
      const next = await kit.update("--to v0.9.0");
      ok(next);
      clean(next);
    }, 600_000);
  });

  it("the older app never runs on the new database: it stops before the change and only the new one starts", async () => {
    oldDatabase();
    installed("v0.8.0");
    const run = await kit.update("--to v0.9.0");
    ok(run);
    const calls = kit.calls().split("\n").map((c) => c.trim());
    const change = calls.findIndex((c) => c.endsWith("-qtA -f -"));
    const stop = calls.findIndex((c) => /^compose .* stop app worker scheduler$/.test(c));
    expect(stop).toBeGreaterThan(-1);
    expect(change).toBeGreaterThan(stop);
    const starts = calls.map((c, i) => (/^(compose .* (up|start|restart)( |$)|start |restart )/.test(c) ? i : -1)).filter((i) => i > stop);
    expect(starts.length).toBeGreaterThan(0);
    expect(starts[0]).toBeGreaterThan(change);
    expect(kit.running()).toEqual(all("0.9.0"));
  }, 600_000);

  it.each([
    ["empty", {}, 3, /Este banco está vazio|This database is empty/],
    ["good", {}, 0, /Nada a atualizar/],
    // No answer is not an empty database.
    ["empty and silent", { DB_SILENT: "1" }, 0, /Nada a atualizar/],
  ])("already on the newest version, the database %s: says what it found and starts nothing", async (state, env, status, said) => {
    newDatabase();
    if (state !== "good") database(DB, "template0");
    installed("v0.9.0");
    const run = await kit.update("--to v0.9.0", { UP_TO_DATE: "1", ...env });
    ok(run, status);
    clean(run);
    expect(run.out).toMatch(said);
    expect(run.out.includes("restore.sh")).toBe(state === "empty");
    expect(/instalação nova[^\n]*install\.sh/.test(run.out)).toBe(state === "empty");
    expect(kit.running()).toEqual(BEFORE.map((s) => s.replace("0.8.0", "0.9.0")));
  }, 600_000);

  it("a version to install, the database empty: refuses with everything on, and restore.sh can still use it", async () => {
    newDatabase();
    database(DB, "template0");
    installed("v0.8.0");
    const run = await kit.update("--to v0.9.0");
    ok(run, 3);
    expect(run.out).toMatch(/Este banco está vazio[\s\S]*restore\.sh/);
    expect(psql(DB, "select count(*) from pg_tables where schemaname = 'public'")).toBe("0");
    expect(kit.running()).toEqual(BEFORE);
    expect(kit.version()).toBe("v0.8.0");
    expect(kit.record()).toBe("");
  }, 600_000);

  // Each empty copy would push a good one out of the fourteen that stay.
  it("a database without the CRM: the backup makes no copy, removes none and says how to put one back; one that does not answer is not taken for empty", async () => {
    newDatabase();
    installed("v0.9.0");
    const dir = join(kit.repo, "backups");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    for (let day = 10; day < 26; day++) writeFileSync(join(dir, `db-202611${day}-030000.sql.gz`), "x");
    const files = () => readdirSync(dir).filter((f) => f !== ".backup.lock");
    const before = files();
    const backup = join(process.cwd(), process.env.KIT_UNDER_TEST ?? "selfhost-kit", "backup.sh");
    database(DB, "template0");
    const run = await kit.run([backup]);
    ok(run, 1);
    expect(run.out).toMatch(/Este banco está vazio[\s\S]*restore\.sh/);
    expect(files()).toEqual(before);
    newDatabase();
    const silent = await kit.run([backup], { DB_SILENT: "*tabelas-nossas*" });
    ok(silent);
    const made = () => files().filter((f) => f.startsWith("db-") && !before.includes(f));
    expect(made(), silent.out).toHaveLength(1);
    // A new installation where nobody created a company yet has the tables: it is not empty.
    rmSync(join(dir, made()[0]!));
    psql(DB, "truncate table public.organizations cascade");
    const fresh = await kit.run([backup]);
    ok(fresh);
    expect(made(), fresh.out).toHaveLength(1);
  }, 600_000);

  // What arrives with the CRM off is in the memory of WAHA, and is lost with its container.
  describe("WAHA is created again only with the CRM on", () => {
    const WITH_CRM = "app on, no page";
    const at = (what: RegExp) => kit.calls().split("\n").findIndex((c) => what.test(c.trim()));

    it("by the update.sh of the published version, before the page goes up and anything stops, and once", async () => {
      oldDatabase();
      installed("v0.8.0");
      const run = await kit.update("--to v0.9.0");
      ok(run);
      expect(kit.wahaCreated(), run.out).toEqual([WITH_CRM]);
      expect(run.out).toMatch(/WhatsApp de volta/);
      const waha = at(/up -d --no-deps waha$/);
      expect(waha).toBeGreaterThan(-1);
      expect(waha).toBeLessThan(at(/--name arcanex-manutencao/));
      expect(waha).toBeLessThan(at(/stop app/));
    }, 600_000);

    it("the database refuses the change: WAHA is not created again with the CRM off, neither then nor in the next try", async () => {
      oldDatabase();
      installed("v0.8.0");
      psql(DB, "alter table public.contacts owner to kit_operator");
      const refused = await kit.update("--to v0.9.0", { DB_USER: "kit_applies" });
      ok(refused, 3);
      expect(kit.wahaCreated(), refused.out).toEqual([WITH_CRM]);
      expect(kit.version()).toBe("v0.8.0");
      psql(DB, "alter table public.contacts owner to postgres");
      const next = await kit.update("--to v0.9.0");
      ok(next);
      expect(kit.wahaCreated(), next.out).toEqual([WITH_CRM]);
      expect(kit.env("WAHA_IMAGE")).toBe(kit.wahaImage());
    }, 600_000);

    it("the image that the operator chose is the one it runs with", async () => {
      oldDatabase();
      installed("v0.8.0");
      kit.setEnv("WAHA_IMAGE", "x/waha-plus:2026.10.1");
      ok(await kit.update("--to v0.9.0"));
      expect([kit.env("WAHA_IMAGE"), kit.wahaImage()]).toEqual(["x/waha-plus:2026.10.1", "x/waha-plus:2026.10.1"]);
      expect(kit.wahaCreated()).toEqual([WITH_CRM]);
    }, 600_000);

    // The published agent turns on by itself what it thinks did not come back, and what that depends on.
    it.each([
      ["the published agent", "v0.8.0", "0.9.0", [WITH_CRM], '"status":"failed"'],
      ["the agent of this kit", "v0.9.0", "0.9.1", [], '"status":"failed_rolled_back"'],
    ])("asked for on the screen, and the new version does not answer (%s): created once at most, and the scheduler stays off", async (_, from, to, created, told) => {
      if (from === "v0.8.0") oldDatabase();
      else newDatabase();
      installed(from);
      const run = await kit.panel(`v${to}`, { SICK: to });
      ok(run);
      const log = kit.file(".update.log");
      expect(log).toContain(`✓ O CRM voltou na ${from}.`);
      expect(kit.wahaCreated(), log).toEqual(created);
      if (created.length) expect(kit.env("WAHA_IMAGE")).toBe(kit.wahaImage());
      expect(kit.running()).toEqual(BEFORE.map((s) => s.replace("0.8.0", from.slice(1))));
      expect(kit.told()).toEqual([told]);
    }, 900_000);

    it("the same version again: it stays as it is, and nothing is said about it", async () => {
      newDatabase();
      installed("v0.9.0");
      const run = await kit.update("--to v0.9.0 --force");
      ok(run);
      expect(kit.wahaCreated()).toEqual([]);
      expect(run.out).not.toMatch(/WAHA|WhatsApp de volta|WhatsApp ainda/);
    }, 600_000);

    it("the numbers do not come back in time: it says so and goes on", async () => {
      oldDatabase();
      installed("v0.8.0");
      const run = await kit.update("--to v0.9.0", { NUMBERS_BACK_AFTER: "9999", WAHA_ESPERA_S: "1" });
      ok(run);
      expect(run.out).toMatch(/O WhatsApp ainda não voltou/);
      expect(kit.wahaCreated()).toEqual([WITH_CRM]);
    }, 600_000);

    it("no WAHA of ours: not touched, and not on the screen", async () => {
      oldDatabase();
      installed("v0.8.0");
      rmSync(join(kit.state, "services/waha"));
      const run = await kit.update("--to v0.9.0");
      ok(run);
      // The line about the pin of the .env was always said, with WAHA on or off.
      expect(run.out.replace(/^.*\(WAHA atualizado para .*$/m, "")).not.toMatch(/WAHA|WhatsApp de volta|WhatsApp ainda/);
      expect(kit.calls()).not.toMatch(/compose .*(up|stop|hash).* waha/);
    }, 600_000);

    it("cut with the CRM off and WAHA still the older one: the CRM comes up first", async () => {
      oldDatabase();
      installed("v0.8.0");
      const older = readFileSync(join(kit.state, "hash-waha"), "utf8");
      expect((await kit.update("--to v0.9.0", { CUT: "compose * stop app*", CUT_WHEN: "after" })).signal).toBe("SIGKILL");
      writeFileSync(join(kit.state, "hash-waha"), older);
      rmSync(join(kit.state, "waha-created"));
      const next = await kit.update(FINISH);
      ok(next);
      expect(kit.wahaCreated(), next.out).toEqual([WITH_CRM]);
      expect(kit.version()).toBe("v0.9.0");
    }, 600_000);

    it("going back to the older version", async () => {
      newDatabase();
      installed("v0.9.0");
      const run = await kit.update(GIVE_UP);
      ok(run);
      expect(kit.wahaCreated(), run.out).toEqual([WITH_CRM]);
    }, 600_000);
  });

  it.each(["in the .env", "given only to the command"])("the voice agent, its profile %s: off while the database changes, and with the images of the version, forward and back", async (profile) => {
    oldDatabase();
    kit.installed("v0.8.0", { scheduler: "exited", "voice-agent": "running" });
    if (profile === "in the .env") appendFileSync(join(kit.repo, ".env"), "COMPOSE_PROFILES=telefonia\n");
    ok(await kit.update("--to v0.9.0"));
    const calls = kit.calls().split("\n").map((c) => c.trim());
    const stop = calls.findIndex((c) => /^compose .*stop voice-agent$/.test(c));
    expect(stop).toBeGreaterThan(-1);
    expect(stop).toBeLessThan(calls.findIndex((c) => c.endsWith("-qtA -f -")));
    expect(kit.running()).toContain("voice-agent 0.9.0");
    ok(await kit.update(GIVE_UP));
    expect(kit.running()).toContain("voice-agent 0.8.0");
  }, 600_000);

  it("asks the server for no more places than it reserved", async () => {
    oldDatabase();
    installed("v0.8.0");
    ok(await kit.update("--to v0.9.0"));
    const [reserved, asked] = [/ARCANEX lugares (\d+)/, /ARCANEX pedidos (\d+)/].map((r) => Number(kit.file(".arcanex-banco.log").match(r)?.[1]));
    expect(asked).toBeGreaterThan(1000);
    expect(asked).toBeLessThan(reserved!);
  }, 600_000);

  // Going back leaves the database as it is: the older code has to live with it.
  it("the published version finds in the new database everything it asks for, and is asked for nothing new", () => {
    const [before, after] = [surface(DB_OLD), surface(DB_NEW)];
    expect(before.functions.length).toBeGreaterThan(100);
    expect(missing(before, after)).toEqual([]);
    const tables = new Set(before.columns.map((x) => x.split(".")[0]));
    const already = new Set(requiredColumns(DB_OLD));
    expect(requiredColumns(DB_NEW).filter((c) => !already.has(c) && tables.has(c.split(".")[0]!))).toEqual([]);
  }, 60_000);

  it.each<[string, Record<string, string>]>([
    ["the older images are about to start", { CUT: "compose * up -d*" }],
    ["the older app started, its health unknown", { CUT: "compose * exec *" }],
    ["the code switch has not begun", { CUT_GIT: "before", CUT_GIT_TO: "v0.8.0" }],
    ["the code switch is half done", { CUT_GIT: "half", CUT_GIT_TO: "v0.8.0" }],
  ])("going back, cut when %s: the same command finishes it", async (_name, cut) => {
    newDatabase();
    installed("v0.9.0");
    const run = await kit.update(GIVE_UP, cut);
    expect(run.signal, run.out).toBe("SIGKILL");
    expect(kit.record()).toContain("sentido=volta");
    const next = await kit.update(FINISH);
    ok(next);
    clean(next);
    expect(kit.version()).toBe("v0.8.0");
    expect(kit.running()).toEqual(BEFORE);
    expect(openRules()).toBe("true,true");
    expect(organizations()).toBe("2");
  }, 600_000);

  it.each(["before", "half", "after"])("forward from this kit, cut in the code switch (%s)", async (when) => {
    newDatabase();
    installed("v0.9.0");
    const run = await kit.update("--to v0.9.1", { CUT_GIT: when, CUT_GIT_TO: "v0.9.1" });
    expect(run.signal, run.out).toBe("SIGKILL");
    expect(kit.record()).toContain("etapa=codigo");
    const next = await kit.update(FINISH);
    ok(next);
    clean(next);
    expect(kit.version()).toBe("v0.9.1");
    expect(kit.running()).toEqual(all("0.9.1"));
    expect(kit.file(".update-de-onde-vim").trim()).toBe("v0.9.0");
  }, 600_000);

  it("the new version does not answer: the one that ran comes back by itself, and the next run tries again", async () => {
    oldDatabase();
    installed("v0.8.0");
    const sick = await kit.update("--to v0.9.0", { SICK: "0.9.0" });
    ok(sick, 1);
    expect(kit.running()).toEqual(BEFORE);
    expect(kit.env("APP_IMAGE")).toMatch(/:0\.8\.0$/);
    expect(sick.out).toContain("O banco já está na v0.9.0; falta ligar a versão nova.");
    expect(sick.out).toContain("✓ O CRM voltou na v0.8.0.");
    expect(openRules()).toBe("true,true");
    const next = await kit.update(FINISH);
    ok(next);
    clean(next);
    expect(kit.running()).toEqual(all("0.9.0"));
    expect(picture(DB)).toBe(newPicture);
  }, 900_000);

  // The reviewer's P1: skipped in silence, this table stayed without the second-factor rule.
  it.each(["v0.8.0", "v0.9.0"])("a module's table that belongs to somebody else stops the update from %s, untouched and named", async (from) => {
    if (from === "v0.8.0") oldDatabase();
    else newDatabase();
    psql(DB, `insert into public.modulos_instalados (modulo, estado) values ('ouvidoria', 'ativo') on conflict (modulo) do update set estado = 'ativo';
      select public.fn_ouvidoria_provisionar(); alter table public.ouvidoria_manifestacoes owner to kit_operator;`);
    installed(from);
    const before = picture(DB);
    const run = await kit.update("--to v0.9.1", { DB_USER: "kit_applies" });
    ok(run, 3);
    clean(run);
    expect(run.out).toContain("tabela do produto que pertence a outra conta do banco: ouvidoria_manifestacoes (kit_operator)");
    expect(run.out).toContain(`✓ O CRM voltou na ${from}.`);
    expect(picture(DB)).toBe(before);
    expect(kit.version()).toBe(from);
    expect(kit.running()).toEqual(BEFORE.map((s) => s.replace("0.8.0", from.slice(1))));

    psql(DB, "alter table public.ouvidoria_manifestacoes owner to postgres");
    const next = await kit.update("--to v0.9.1", { DB_USER: "kit_applies" });
    ok(next);
    clean(next);
    expect(psql(DB, "select count(*) from pg_policy where polrelid = 'public.ouvidoria_manifestacoes'::regclass and polname = 'mfa_session_proven'")).toBe("1");
  }, 900_000);

  it("going back without the older images: says how to build them, and builds them from the files of that version with the CRM running", async () => {
    newDatabase();
    installed("v0.9.0");
    const before = kit.running();
    const no = await kit.update(GIVE_UP, { NO_REGISTRY: "1" });
    ok(no, 3);
    expect(no.out).toContain("ARCANEX_BUILD_LOCAL=1 bash selfhost-kit/update.sh --to v0.8.0 --force");
    expect(kit.running()).toEqual(before);
    expect(kit.built()).toBe("");

    const back = await kit.update(GIVE_UP, { NO_REGISTRY: "1", ARCANEX_BUILD_LOCAL: "1" });
    ok(back);
    clean(back);
    expect(kit.built()).toBe("0.8.0 app worker scheduler old files");
    expect(kit.calls().split("\n").findIndex((c) => / build /.test(c))).toBeLessThan(kit.calls().split("\n").findIndex((c) => / (stop|up -d) /.test(c)));
    expect(kit.version()).toBe("v0.8.0");
    expect(kit.running()).toEqual(BEFORE);
  }, 600_000);

  it("going back, Docker refuses the older images: says it did not, and leaves the version that runs", async () => {
    newDatabase();
    installed("v0.9.0");
    const back = await kit.update(GIVE_UP, { UP_FAILS: "0.8.0" });
    ok(back, 1);
    expect(back.out).not.toMatch(/✓ O CRM (voltou|segue no ar) na v0\.8\.0/);
    expect(back.out).toContain("A volta para a v0.8.0 não terminou.");
    expect(kit.version()).toBe("v0.9.0");
    expect(kit.env("APP_IMAGE")).toMatch(/:0\.9\.0$/);
    expect(kit.running()).toEqual(BEFORE.map((s) => s.replace("0.8.0", "0.9.0")));
    const next = await kit.update(FINISH);
    ok(next);
    expect(kit.running()).toEqual(BEFORE);
  }, 600_000);

  it("the database goes silent once the change is in: the CRM stays off while nobody knows, and the same command finishes it", async () => {
    oldDatabase();
    installed("v0.8.0");
    const run = await kit.update("--to v0.9.0", { DB_SILENT: "after-apply" });
    ok(run, 3);
    expect(run.out).toContain("não sei se a mudança entrou");
    expect(run.out).not.toMatch(/✓ O CRM/);
    expect(kit.running().filter((s) => /^(app|worker|scheduler|supabase)/.test(s))).toEqual([]);
    expect(kit.record()).toContain("etapa=banco");
    expect(kit.record()).toContain("servicos=app caddy waha worker");
    const next = await kit.update(FINISH);
    ok(next);
    clean(next);
    expect(kit.version()).toBe("v0.9.0");
    expect(kit.running()).toEqual(all("0.9.0"));
    expect(picture(DB)).toBe(newPicture);
  }, 600_000);

  it("cut while the .env points at another database than the one of a restore that is not over: nothing is turned on over that one", async () => {
    oldDatabase();
    installed("v0.8.0");
    expect((await kit.update("--to v0.9.0", { CUT: "compose * up -d" })).signal).toBe("SIGKILL");
    const mark = join(kit.repo, ".arcanex-em-curso-api");
    writeFileSync(mark, "quem=repor\netapa=carga\nendereco=x/y\nservicos=app\napi=supabase-rest\n");
    const [record, running] = [kit.record(), kit.running()];
    for (const command of [FINISH, GIVE_UP]) {
      const next = await kit.update(command);
      ok(next, 3);
      expect(next.out).toContain("Este banco está incompleto: não ligo o CRM nele. Não mexi em nada.");
      expect(next.out).toContain("aponte o .env para o banco que você usava");
      expect([kit.record(), kit.running()]).toEqual([record, running]);
    }
    // Under another address, only the database itself can say which one it is.
    writeFileSync(mark, "quem=repor\netapa=carga\nendereco=somewhere/else\nidentidade=1/other\nservicos=app\napi=supabase-rest\n");
    const silent = await kit.update(FINISH, { DB_SILENT: "*id-do-banco*" });
    ok(silent, 3);
    expect(silent.out).toContain("O banco não respondeu. Não mexi nele.");
    expect([kit.record(), kit.running()]).toEqual([record, running]);
    ok(await kit.update(FINISH));
    expect(kit.running().filter((s) => !s.startsWith("supabase"))).toEqual(all("0.9.0").filter((s) => !s.startsWith("supabase")));
  }, 600_000);

  // With Supabase in the cloud there is no piece of the API here to keep off: the record is all there is.
  it("a restore cut halfway in the cloud, then another database, then that one again: it is refused and nothing is turned on over it", async () => {
    newDatabase();
    installed("v0.9.0");
    writeFileSync(join(kit.repo, ".arcanex-em-curso"), "quem=repor\nsentido=\netapa=carga\nalvo=v0.9.0\nservicos=app worker\nendereco=cloud/half\nidentidade=1/half\napi=\n");
    const other = await kit.update();
    ok(other);
    expect(kit.record()).toBe("");

    const url = kit.env("SUPABASE_DB_URL");
    kit.answers({ SUPABASE_DB_URL: "postgresql://cloud/half" });
    const running = kit.running();
    const back = await kit.update();
    ok(back, 3);
    expect(back.out).toContain("Este banco está incompleto: não ligo o CRM nele.");
    expect(back.out).toContain("Tentar de novo: aponte o .env para um banco vazio e rode o restore.sh nele.");
    expect(kit.record()).toContain("etapa=carga");
    expect(kit.running()).toEqual(running);

    kit.answers({ SUPABASE_DB_URL: url });
    ok(await kit.update());
    expect(kit.running()).toEqual(expect.arrayContaining(["app 0.9.0", "worker 0.9.0"]));
  }, 900_000);

  // Every project of a region answers at the same server, port and database: only the account differs.
  const pooler = (project: string) => `postgresql://postgres.${project}:p@ss@aws-0-eu-west-1.pooler.supabase.com:5432/postgres`;
  const direct = (project: string) => `postgresql://postgres:p@ss@db.${project}.supabase.co:5432/postgres`;
  const [HALF, GOOD] = ["abcdefghijklmnopqrst", "zyxwvutsrqponmlkjihg"];
  const marked = (stage: string, project: string) =>
    `quem=repor\nsentido=\netapa=${stage}\nalvo=v0.9.0\nservicos=app worker\nendereco=${project}@aws-0-eu-west-1.pooler.supabase.com:5432/postgres\nidentidade=${identity()}\napi=\n`;
  const identity = () => psql(DB, "select system_identifier || '/' || current_database() from pg_control_system()");

  it.each([["pooler", pooler], ["direct connection", direct]])("a restore cut halfway in one project of the cloud says nothing about another one of the same region (%s)", async (_how, to) => {
    newDatabase();
    installed("v0.9.0");
    const mark = join(kit.repo, ".arcanex-em-curso");
    // The identity is the same on purpose: both may have come from one image.
    writeFileSync(mark, marked("carga", HALF));
    kit.answers({ SUPABASE_DB_URL: to(HALF) });
    const half = await kit.update();
    ok(half, 3);
    expect(half.out).toContain("Este banco está incompleto: não ligo o CRM nele.");
    const refused = await kit.run([`${process.cwd()}/selfhost-kit/backup.sh`]);
    expect(refused.status, refused.out).not.toBe(0);

    kit.answers({ SUPABASE_DB_URL: to(GOOD) });
    const copied = await kit.run([`${process.cwd()}/selfhost-kit/backup.sh`]);
    ok(copied);
    const good = await kit.update();
    ok(good);
    expect(kit.record()).toBe("");
    expect(kit.running()).toEqual(expect.arrayContaining(["app 0.9.0", "worker 0.9.0"]));
    // And the one left halfway is still refused when the .env goes back to it.
    kit.answers({ SUPABASE_DB_URL: to(HALF) });
    ok(await kit.update(), 3);
  }, 900_000);

  it("two accounts at a server that is not of Supabase: the identity decides", async () => {
    newDatabase();
    installed("v0.9.0");
    const mark = join(kit.repo, ".arcanex-em-curso");
    const at = (tenant: string) => kit.answers({ SUPABASE_DB_URL: `postgresql://postgres.${tenant}:x@pooler:6543/postgres` });
    for (const [recorded, status] of [[identity(), 3], ["1/other", 0]] as const) {
      writeFileSync(mark, `quem=repor\nsentido=\netapa=carga\nalvo=v0.9.0\nservicos=app worker\nendereco=one@pooler:6543/postgres\nidentidade=${recorded}\napi=\n`);
      at("two");
      ok(await kit.update(), status);
    }
  }, 900_000);

  it("the data went in and somebody emptied the database since: nothing is turned on over it", async () => {
    newDatabase();
    kit.installed("v0.9.0", { app: "exited", worker: "exited" });
    kit.answers({ SUPABASE_DB_URL: pooler(HALF) });
    const running = kit.running();
    const id = identity();
    psql("postgres", `drop database ${DB} with (force);`);
    psql("postgres", `create database ${DB};`);
    expect(identity()).toBe(id);
    for (const stage of ["banco", "ficheiros"]) {
      writeFileSync(join(kit.repo, ".arcanex-em-curso"), marked(stage, HALF));
      const run = await kit.update();
      ok(run, 3);
      expect(run.out).toContain("Este banco está vazio: o que a cópia trouxe já não está nele.");
      expect(kit.running()).toEqual(running);
      expect(kit.record()).toContain(`etapa=${stage}`);
    }
  }, 600_000);

  it("a way back cut with everything stopped still counts the image of the voice agent as missing", () => {
    newDatabase();
    installed("v0.9.0");
    const missing = (services: string) =>
      execFileSync("bash", ["-c", `KIT_DIR="$PWD/selfhost-kit"; source "$KIT_DIR/_common.sh"; PROJECT_DIR="$1"; printf 'quem=atualizar\\nservicos=${services}\\n' > "$1/.arcanex-em-curso"; docker() { return 1; }; servicos_no_ar() { :; }; imagens_em_falta v0.8.0; rm -f "$1/.arcanex-em-curso"`, "_", kit.repo], { encoding: "utf8" });
    expect(missing("app voice-agent worker")).toBe("app worker scheduler voice-agent");
    expect(missing("app worker")).toBe("app worker scheduler ");
  });

  it("a database that does not answer stops nothing", async () => {
    newDatabase();
    installed("v0.9.0");
    const run = await kit.update("--to v0.9.1", { DB_SILENT: "1" });
    ok(run, 3);
    clean(run);
    expect(run.out).toContain("O banco não respondeu. Não mexi nele.");
    expect(run.out).toContain("✓ O CRM segue no ar na v0.9.0: não o parei.");
    expect(kit.version()).toBe("v0.9.0");
    expect(kit.running()).toEqual(BEFORE.map((s) => s.replace("0.8.0", "0.9.0")));
    expect(kit.calls()).not.toMatch(/^compose .* stop /m);
  }, 600_000);

  it("a database that goes silent once the CRM is stopped: says that it waits and for how long, gives up, and all is as before", async () => {
    newDatabase();
    installed("v0.9.0");
    const before = kit.running();
    const run = await kit.update("--to v0.9.1", { DB_SILENT: "*sessao-do-banco*" });
    ok(run, 3);
    clean(run);
    const said = ["Esperando o banco responder, cerca de 60 segundos no máximo.", "Nada mudou nele.", "✓ O CRM voltou na v0.9.0.", "Para tentar de novo:"];
    expect(said.map((s) => run.out.indexOf(s)), run.out).toEqual(said.map((s) => run.out.indexOf(s)).sort((a, b) => a - b));
    for (const s of said) expect(run.out).toContain(s);
    expect(kit.version()).toBe("v0.9.0");
    expect(kit.running()).toEqual(before);
    expect(picture(DB)).toBe(newPicture);
  }, 600_000);

  it("a module that fails: the whole update goes in, and its last words name the module and the reason", async () => {
    newDatabase();
    const provisions = (body: string) => psql(DB, `create or replace function public.fn_zzbroken_provisionar() returns void language plpgsql security definer set search_path = public as $p$ begin ${body} end $p$; revoke execute on function public.fn_zzbroken_provisionar() from public, anon, authenticated;`);
    const state = () => psql(DB, "select estado || '|' || coalesce(motivo_suspensao, '') from public.modulos_instalados where modulo = 'zzbroken'");
    provisions("raise exception 'forced';");
    psql(DB, "insert into public.modulos_instalados (modulo) values ('zzbroken')");
    installed("v0.9.0");
    const run = await kit.update("--to v0.9.1");
    ok(run);
    clean(run);
    expect(run.out.trim().split("\n").slice(-12).join("\n")).toContain("módulo opcional SUSPENSO: zzbroken — P0001: forced");
    expect(kit.version()).toBe("v0.9.1");
    expect(state()).toBe("suspenso|P0001: forced");

    provisions("perform 1;");
    const healthy = await kit.update("--to v0.9.1 --force");
    ok(healthy);
    expect(healthy.out).not.toContain("SUSPENSO");
    expect(state()).toBe("ativo|");
  }, 900_000);

  it.each([["v0.8.0", "v0.9.0", 7], ["v0.9.0", "v0.9.1", 10]])("every module installed and broken, from %s: the update goes in and names them all", async (from, to, count) => {
    if (from === "v0.8.0") oldDatabase();
    else newDatabase();
    installModules(DB);
    const [all, tables] = [modules(DB), moduleTables(DB)];
    expect(all.length).toBeGreaterThanOrEqual(count);
    renameColumns(DB, tables, true);
    const states = () => psql(DB, "select modulo || ' ' || estado from public.modulos_instalados order by modulo").split("\n");
    installed(from);
    const run = await kit.update(`--to ${to}`);
    ok(run);
    clean(run);
    expect(kit.version()).toBe(to);
    for (const m of all) expect(run.out).toContain(`módulo opcional SUSPENSO: ${m}`);
    expect(states()).toEqual(all.map((m) => `${m} suspenso`));
    const skipped = "Estas correções de dados não correram";
    const after = run.out.split(skipped)[1]!.split("\n").slice(1);
    expect(after.slice(0, after.findIndex((l) => !l.startsWith("    ")))).toEqual([
      "0352 sales", "9810 sales", "9811 sale_items",
      ...["financial_entries", "sales", "sale_items", "commissions", "commission_rules", "loyalty_ledger", "honorarios_contratos", "honorarios_parcelas"].map((table) => `9865 ${table}`),
    ].map((l) => `    ${l} (42703)`));

    renameColumns(DB, tables, false);
    const healthy = await kit.update(`--to ${to} --force`);
    ok(healthy);
    expect(healthy.out).not.toContain("SUSPENSO");
    expect(healthy.out).not.toContain(skipped);
    expect(states()).toEqual(all.map((m) => `${m} ativo`));
  }, 900_000);

  it.each([["v0.8.0", "v0.9.0"], ["v0.9.0", "v0.9.1"]])("a proxy address that Caddy cannot read stops the update from %s, and what ran keeps running", async (from, to) => {
    if (from === "v0.8.0") oldDatabase();
    else newDatabase();
    installed(from);
    appendFileSync(join(kit.repo, ".env"), "AUTH_TRUSTED_PROXIES='203.0.113.0/24, 10.0.0.300'\n");
    const before = kit.running();
    const run = await kit.update(`--to ${to}`);
    ok(run, 3);
    expect(run.out).toMatch(/AUTH_TRUSTED_PROXIES.*10\.0\.0\.300/);
    expect(kit.calls()).not.toMatch(/ up -d| stop |-qtA -f -/);
    expect(kit.running()).toEqual(before);
    expect(kit.record()).toBe("");
    expect(kit.git("describe", "--tags", "--exact-match").trim()).toBe(from);
  }, 600_000);

  it("never says that the CRM is back where none was running", async () => {
    newDatabase();
    const off = { app: "exited", worker: "exited", scheduler: "exited", caddy: "exited", waha: "exited" };
    kit.installed("v0.9.0", off);
    psql(DB, "create view public.zz_operator as select * from public.fn_gasto_de_ia_do_mes((select id from public.organizations limit 1)); alter table public.contacts owner to kit_operator");
    const run = await kit.update("--to v0.9.1", { DB_USER: "kit_applies" });
    ok(run, 3);
    clean(run);
    expect(run.out).toContain("Nenhum serviço do CRM corria neste servidor, e não liguei nenhum.");
    expect(run.out).not.toMatch(/O CRM (voltou|segue)/);
    expect(kit.running()).toEqual(["supabase-rest"]);
  }, 600_000);

  // What the login service and the proxy run with goes with the version, and nothing else of the
  // bundled Supabase is touched. Compose itself says whose settings changed.
  it("with its own Supabase: the login service and the proxy get the settings of the version, forward and back", async () => {
    oldDatabase();
    installed("v0.8.0");
    kit.withBundledSupabase("v0.8.0");
    expect(kit.loginSettings()).not.toContain("GOTRUE_BENCH: new");

    const run = await kit.update("--to v0.9.0");
    ok(run);
    clean(run);
    expect(kit.recreated()).toEqual(["auth"]);
    expect(kit.loginSettings()).toContain("GOTRUE_BENCH: new");
    expect(kit.proxyHas("v0.9.0")).toBe(true);

    const back = await kit.update(GIVE_UP);
    ok(back);
    clean(back);
    expect(kit.recreated()).toEqual(["auth"]);
    expect(kit.loginSettings()).not.toContain("GOTRUE_BENCH: new");
    expect(kit.proxyHas("v0.8.0")).toBe(true);

    // It went in, the new version does not answer, and the older one comes back by itself.
    const sick = await kit.update("--to v0.9.0", { SICK: "0.9.0" });
    ok(sick, 1);
    expect(kit.recreated()).toEqual(["auth"]);
    expect(kit.loginSettings()).not.toContain("GOTRUE_BENCH: new");
    const next = await kit.update(FINISH);
    ok(next);
    clean(next);
    expect(kit.recreated()).toEqual(["auth"]);
    expect(kit.proxyHas("v0.9.0")).toBe(true);

    // The database refused: the code, the images and the login service are the ones from before.
    oldDatabase();
    installed("v0.8.0");
    kit.withBundledSupabase("v0.8.0");
    psql(DB, "alter table public.contacts owner to kit_operator");
    const refused = await kit.update("--to v0.9.0", { DB_USER: "kit_applies" });
    ok(refused, 3);
    clean(refused);
    expect(kit.version()).toBe("v0.8.0");
    expect(kit.loginSettings()).not.toContain("GOTRUE_BENCH: new");
  }, 1_200_000);

  // The login service asks the database for the limit of sign-in attempts. Asked for a
  // function that is not there, it refuses everybody: the bench writes that down.
  it("the limit of sign-in attempts goes on once the database has it, and never locks anybody out", async () => {
    oldDatabase();
    installed("v0.8.0");
    kit.withBundledSupabase("v0.8.0");
    // First asked before the login service is created again: it is still the old one, without the hook.
    const early = await kit.update("--to v0.9.0", { CUT: "*fn_limite_de_tentativas_do_auth(jsonb)*" });
    expect(early.signal, early.out).toBe("SIGKILL");
    expect(kit.brake()).toBe("none");
    expect(kit.lockedOut()).toBe("");
    // Asked again once the database is in: the login service of the new version is up, with the hook still off.
    const cut = await kit.update("--to v0.9.0", { CUT: "*fn_limite_de_tentativas_do_auth(jsonb)*", CUT_NTH: "2" });
    expect(cut.signal, cut.out).toBe("SIGKILL");
    expect(kit.brake()).toBe("false");
    expect(kit.lockedOut()).toBe("");
    const run = await kit.update(FINISH);
    ok(run);
    clean(run);
    expect(kit.brake()).toBe("true");

    // Back on the older version, whose kit then puts back a copy made before the limit existed.
    ok(await kit.update(GIVE_UP));
    expect(kit.brake()).toBe("none");
    oldDatabase();
    psql(DB, "alter table public.contacts owner to kit_operator");
    const refused = await kit.update("--to v0.9.0", { DB_USER: "kit_applies" });
    ok(refused, 3);
    clean(refused);
    expect(kit.lockedOut()).toBe("");
    psql(DB, "alter table public.contacts owner to postgres");
    const again = await kit.update("--to v0.9.0");
    ok(again);
    clean(again);
    expect(kit.brake()).toBe("true");
    expect(kit.lockedOut()).toBe("");
  }, 1_200_000);

  it("a login service that does not start again: the update ends, and says how to try again", async () => {
    newDatabase();
    installed("v0.9.0");
    kit.withBundledSupabase("v0.9.0");
    const run = await kit.update("--to v0.9.1", { LOGIN_STAYS: "1" });
    ok(run);
    clean(run);
    expect(run.out).toContain("não consegui reiniciar o login do Supabase.");
    expect(run.out).toContain("Para tentar de novo: bash selfhost-kit/update.sh --force");
    ok(await kit.update("--to v0.9.1 --force"));
    expect(kit.brake()).toBe("true");
  }, 600_000);
});
