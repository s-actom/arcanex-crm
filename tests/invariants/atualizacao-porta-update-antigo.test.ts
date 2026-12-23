/**
 * The real update.sh of the installed version (07209adc89), forward and back,
 * against a real Postgres with data. v0.8.0 is that version, v0.9.0 is the
 * selfhost kit and baseline of the working tree, v0.9.1 one commit above it.
 * Only docker, cron, curl, flock and the backup are doubles; the psql inside the
 * doubled container is the real one.
 */
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const container = process.env.TEST_DB_CONTAINER ?? "";
const OLD = "07209adc89";
const DB = "porta_antiga";
const work = mkdtempSync(join(tmpdir(), "antigo-"));
const repo = join(work, "arcanex-crm");
const bin = join(work, "bin");
const state = join(work, "services");

function sh(cmd: string, args: string[], cwd = work): string {
  return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).trim();
}
function psql(database: string, script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", container, "psql", "-U", "postgres", "-d", database, "-qAt", "-v", "ON_ERROR_STOP=1"],
    { input: script, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 },
  ).trim();
}
const usage = () => psql(DB, "select has_schema_privilege('authenticated','public','usage')");
const marker = () => existsSync(join(repo, ".arcanex-acesso-pendente"));
const version = () => sh("git", ["describe", "--tags", "--exact-match", "HEAD"], repo);
const running = () => readFileSync(state, "utf8").trim();

const DOCKER = `#!/usr/bin/env bash
case "\${1:-}" in
  run)
    shift; file=""; mounts=()
    while [ $# -gt 0 ]; do case "$1" in --rm|-i) shift ;; -v) mounts+=("$2"); shift 2 ;; -e|--network) shift 2 ;; *) break ;; esac; done
    [ "\${2:-}" = psql ] || exit 0
    shift 3
    args=(); while [ $# -gt 0 ]; do case "$1" in
      -f) for m in \${mounts[@]+"\${mounts[@]}"}; do [[ "$m" == *":$2:ro" ]] && file="\${m%%:*}"; done; shift 2 ;;
      *) args+=("$1"); shift ;; esac; done
    case "\${FAIL_ON:-}:\${args[*]:-}" in ?*:*fechar-porta*) [[ "\${args[*]}" == *"$FAIL_ON"* ]] && { echo 'psql: error: connection to server was lost' >&2; exit 2; } ;; esac
    if [ -n "$file" ]; then exec "$REAL_DOCKER" exec -i -e PGAPPNAME=aplica "$TEST_DB_CONTAINER" psql -U postgres -d "\${PGDB:-${DB}}" \${args[@]+"\${args[@]}"} < "$file"; fi
    exec "$REAL_DOCKER" exec -i "$TEST_DB_CONTAINER" psql -U postgres -d "\${PGDB:-${DB}}" \${args[@]+"\${args[@]}"} ;;
  buildx) exit 0 ;;
  compose)
    case "$*" in
      *" exec "*) printf 'healthy\\n{"data":{"status":"healthy","version":"0.9.0","checks":{"supabase":{"status":"ok","latency_ms":1}}}}\\n' ;;
      *" stop "*) echo stopped > "$SERVICES" ;;
      *" up "*) echo running > "$SERVICES" ;;
      *" ps "*) for s in app worker scheduler caddy; do echo "$s $(cat "$SERVICES")"; done ;;
    esac ;;
esac
exit 0
`;

/** Runs the update.sh that is on disk, as an operator would. */
function update(to: string, env: Record<string, string> = {}) {
  return new Promise<{ status: number | null; out: string }>((resolve) => {
    const child = spawn("bash", ["selfhost-kit/update.sh", "--to", to, "--force"], {
      cwd: repo,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        REAL_DOCKER: sh("bash", ["-c", "command -v docker"]),
        SERVICES: state,
        BASELINE_ESPERA_S: "0",
        TMPDIR: work,
        ...env,
      },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (status) => resolve({ status, out }));
  });
}

async function sampled<T>(run: () => Promise<T>) {
  const sampler = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", DB, "-qAt"]);
  let out = "";
  sampler.stdout.on("data", (d) => (out += d));
  sampler.stdin.write(
    "set application_name='amostra';\n" +
      "select has_schema_privilege('authenticated','public','usage'), exists(select 1 from pg_stat_activity where application_name='aplica') \\watch 0.05\n",
  );
  const result = await run();
  psql("postgres", "select pg_terminate_backend(pid) from pg_stat_activity where application_name='amostra'");
  sampler.stdin.end();
  await new Promise((r) => sampler.on("close", r));
  const samples = out.split("\n").filter((l) => /^[tf]\|[tf]$/.test(l));
  return {
    result,
    applying: samples.filter((s) => s.endsWith("|t")).length,
    openWhileApplying: samples.filter((s) => s === "t|t").length,
  };
}

function freshDatabase() {
  const prelude = readFileSync("scripts/test-db.sh", "utf8")
    .split(/echo "==> prelude:.*\n/)[1]!
    .split(/psql_install <<'SQL'\n/)[1]!
    .split(/\nSQL\n/)[0]!;
  psql("postgres", `drop database if exists ${DB} with (force);`);
  psql("postgres", `create database ${DB};`);
  psql(DB, prelude);
  psql(DB, sh("git", ["show", `${OLD}:supabase/baseline.sql`], process.cwd()));
  psql(DB, "insert into public.organizations (slug, legal_name, display_name) values ('porta-a', 'A', 'A'), ('porta-b', 'B', 'B')");
}
const organizations = () => psql(DB, "select count(*) from public.organizations where slug like 'porta-%'");

/** Functions (name, argument names, defaults, returned columns) and columns a version of the app can ask for. */
const surface = () => {
  const rows = psql(
    DB,
    "select json_build_object('name', p.proname, 'args', coalesce(array(select a.n from unnest(p.proargnames, coalesce(p.proargmodes, array_fill('i'::\"char\", array[p.pronargs]))) a(n, m) where a.m in ('i','b','v')), '{}'), " +
      "'defaults', p.pronargdefaults, 'returns', coalesce((select array_agg(a.n) from unnest(p.proargnames, p.proargmodes) a(n, m) where a.m in ('o','t')), array[pg_get_function_result(p.oid)])) " +
      "from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f'",
  );
  const columns = psql(DB, "select table_name || '.' || column_name from information_schema.columns where table_schema='public'");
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
const requiredColumns = () =>
  psql(
    DB,
    "select table_name || '.' || column_name from information_schema.columns where table_schema='public' and is_nullable='NO' and column_default is null and is_generated='NEVER' and is_identity='NO'",
  ).split("\n");

/** An operator's object that makes the same statement of the baseline fail for ever. */
const blocker =
  "create view public.zz_vista_do_operador as select * from public.fn_gasto_de_ia_do_mes((select id from public.organizations limit 1))";

beforeAll(() => {
  mkdirSync(bin);
  writeFileSync(join(bin, "docker"), DOCKER);
  writeFileSync(join(bin, "crontab"), '#!/bin/sh\n[ "$1" = "-" ] && cat >/dev/null\nexit 0\n');
  writeFileSync(join(bin, "flock"), "#!/bin/sh\nexit 0\n");
  writeFileSync(join(bin, "curl"), '#!/bin/sh\nprintf \'{"tag_name":"v0.9.0"}\\n\'\n');
  writeFileSync(join(bin, "uname"), '#!/bin/sh\n[ "$*" = "-m" ] && { echo x86_64; exit 0; }\nexec /usr/bin/uname "$@"\n');
  for (const f of ["docker", "crontab", "flock", "curl", "uname"]) chmodSync(join(bin, f), 0o755);

  const source = process.cwd();
  sh("git", ["clone", "--quiet", "--shared", "--no-checkout", source, repo]);
  const git = (...args: string[]) => sh("git", ["-c", "user.name=t", "-c", "user.email=t@t.t", ...args], repo);
  git("remote", "set-url", "origin", repo);
  const stubBackup = () => writeFileSync(join(repo, "selfhost-kit/backup.sh"), "#!/usr/bin/env bash\nexit 0\n");
  git("checkout", "--quiet", "--detach", OLD);
  stubBackup();
  git("commit", "--quiet", "--no-verify", "-am", "installed version");
  git("tag", "-f", "v0.8.0");
  git("read-tree", "--reset", "-u", sh("git", ["rev-parse", "HEAD"], source));
  cpSync(join(source, "selfhost-kit"), join(repo, "selfhost-kit"), { recursive: true });
  cpSync(join(source, "supabase/baseline.sql"), join(repo, "supabase/baseline.sql"));
  stubBackup();
  git("add", "-A", "selfhost-kit", "supabase/baseline.sql");
  git("commit", "--quiet", "--no-verify", "--allow-empty", "-m", "this kit");
  git("tag", "-f", "v0.9.0");
  git("commit", "--quiet", "--no-verify", "--allow-empty", "-m", "next");
  git("tag", "-f", "v0.9.1");
  git("checkout", "--quiet", "v0.8.0");
  writeFileSync(
    join(repo, ".env"),
    [
      "APP_IMAGE=x/app:0.8.0",
      "WORKER_IMAGE=x/worker:0.8.0",
      "SCHEDULER_IMAGE=x/scheduler:0.8.0",
      "VOICE_AGENT_IMAGE=x/voice:0.8.0",
      "SUPABASE_DB_URL=postgresql://x/y",
      "NEXT_PUBLIC_APP_URL=https://crm.example.com",
      "INTERNAL_SECRET=test",
      "NUVEMSHOP_OAUTH_ENCRYPTION_KEY=test",
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
}, 600_000);

afterAll(() => {
  psql("postgres", `drop database if exists ${DB} with (force);`);
  rmSync(work, { recursive: true, force: true });
});

function installed(tag: string) {
  sh("git", ["checkout", "--quiet", "-f", tag], repo);
  for (const f of [".arcanex-acesso-pendente", ".arcanex-acesso-pendente-porta"]) rmSync(join(repo, f), { force: true });
  writeFileSync(state, "running\n");
}

describe("updating from the installed version and going back", () => {
  it("forward: the old update.sh never applies the baseline with the door open", async () => {
    freshDatabase();
    installed("v0.8.0");
    const run = await sampled(() => update("v0.9.0"));
    expect(run.result.status, run.result.out).toBe(0);
    expect(run.applying).toBeGreaterThan(5);
    expect(run.openWhileApplying).toBe(0);
    expect(usage()).toBe("t");
    expect(marker()).toBe(false);
    expect(running()).toBe("running");
    expect(organizations()).toBe("2");
  }, 900_000);

  it("back: the version that does not know the door is left with it open", async () => {
    const run = await update("v0.8.0");
    expect(version()).toBe("v0.8.0");
    expect(run.status, run.out).toBe(0);
    expect(usage()).toBe("t");
    expect(marker()).toBe(false);
    expect(running()).toBe("running");
    expect(organizations()).toBe("2");
  }, 900_000);

  it("back with the door left closed by a failed update: it opens first", async () => {
    installed("v0.9.0");
    psql(DB, "revoke usage on schema public from public, anon, authenticated");
    writeFileSync(join(repo, ".arcanex-acesso-pendente"), "x/y\n\napp\n");
    writeFileSync(join(repo, ".arcanex-acesso-pendente-porta"), "GRANT USAGE ON SCHEMA public TO anon, authenticated;\n");
    const run = await update("v0.8.0");
    expect(run.status, run.out).toBe(0);
    expect(usage()).toBe("t");
    expect(marker()).toBe(false);
    expect(running()).toBe("running");
  }, 900_000);

  it("a connection lost on closing changes nothing and turns nothing off", async () => {
    for (const from of ["v0.8.0", "v0.9.0"]) {
      installed(from);
      const run = await update("v0.9.1", { FAIL_ON: "fechar-porta" });
      expect(run.status, run.out).toBe(3);
      expect(run.out).toContain("nada mudou");
      expect(run.out).not.toContain("unbound variable");
      expect(usage()).toBe("t");
      expect(marker()).toBe(false);
      expect(running()).toBe("running");
      expect(version()).toBe(from);
    }
  }, 900_000);

  it("an error that repeats brings the running version back and names the object", async () => {
    freshDatabase();
    const before = surface();
    const requiredBefore = new Set(requiredColumns());
    psql(DB, blocker);
    for (const [from, status] of [["v0.8.0", 3], ["v0.9.0", 1]] as const) {
      installed(from);
      const run = await update("v0.9.1");
      expect(run.status, run.out).toBe(status);
      expect(run.out).toContain("zz_vista_do_operador");
      expect(usage()).toBe("t");
      expect(marker()).toBe(false);
      expect(running()).toBe("running");
      expect(version()).toBe(from);
      expect(organizations()).toBe("2");
    }
    // What the installed version asks for is all still there on the half-updated database.
    expect(missing(before, surface())).toEqual([]);
    const tables = new Set(before.columns.map((x) => x.split(".")[0]));
    expect(requiredColumns().filter((c) => !requiredBefore.has(c) && tables.has(c.split(".")[0]!))).toEqual([]);
  }, 900_000);

  it("rules that do not check out: closed, the screen gives the object and both exits", async () => {
    psql(DB, "create table public.zz_do_operador(id int); grant select on public.zz_do_operador to authenticated");
    installed("v0.8.0");
    mkdirSync(join(repo, "backups"), { recursive: true });
    writeFileSync(join(repo, "backups/db-20260101-000000.sql.gz"), "x");
    const run = await update("v0.9.0");
    expect(run.status, run.out).toBe(3);
    expect(run.out).toContain("zz_vista_do_operador");
    expect(run.out).toContain("zz_do_operador");
    expect(run.out).toMatch(/restore\.sh \S*backups\/db-20260101-000000\.sql\.gz/);
    expect(usage()).toBe("f");
    expect(marker()).toBe(true);
    expect(running()).toBe("stopped");

    psql(DB, "drop table public.zz_do_operador; drop view public.zz_vista_do_operador");
    const next = await update("v0.9.0");
    expect(next.status, next.out).toBe(0);
    expect(usage()).toBe("t");
    expect(marker()).toBe(false);
    expect(running()).toBe("running");
  }, 900_000);

  it("a session holding a table is named and the update does not wait for ever", async () => {
    installed("v0.9.0");
    const holder = spawn("docker", ["exec", "-i", "-e", "PGAPPNAME=segura", container, "psql", "-U", "postgres", "-d", DB, "-qAt"]);
    holder.stdin.write("begin; lock table public.contacts in access exclusive mode; select pg_sleep(600);\n");
    await new Promise((r) => setTimeout(r, 2000));
    const run = await update("v0.9.1", { BASELINE_LOCK_TIMEOUT: "1s", BASELINE_TENTATIVAS: "1" });
    psql("postgres", "select pg_terminate_backend(pid) from pg_stat_activity where application_name='segura'");
    holder.stdin.end();
    expect(run.out).toMatch(/processo \d+ \(postgres, segura/);
    expect(run.out).toContain("pg_terminate_backend");
    expect(usage()).toBe("t");
    expect(marker()).toBe(false);
    expect(running()).toBe("running");
  }, 900_000);

  it("the copy made before the update goes back into an empty database, odd table names included", async () => {
    freshDatabase();
    const odd = ['"clientes (1)"', `"d'agua"`, '"a|b"', '"x""y"', '"linha\nnova"'];
    for (const t of odd) {
      psql(DB, `create table public.${t}(id int); insert into public.${t} values (1), (2); alter table public.${t} enable row level security;`);
    }
    psql(DB, 'create policy zz_do_operador on public."a|b" using (true)');
    const dump = join(work, "db-copia.sql.gz");
    sh("bash", ["-c", `set -o pipefail; docker exec ${container} pg_dump -U postgres --no-owner --no-privileges ${DB} | gzip > "${dump}"`]);
    const copy = `${DB}_copia`;
    psql("postgres", `drop database if exists ${copy} with (force);`);
    psql("postgres", `create database ${copy};`);
    psql(copy, readFileSync("scripts/test-db.sh", "utf8").split(/echo "==> prelude:.*\n/)[1]!.split(/psql_install <<'SQL'\n/)[1]!.split(/\nSQL\n/)[0]!);
    installed("v0.9.0");
    const out = execFileSync("bash", ["-c", `printf 'RESTAURAR\\n' | bash selfhost-kit/restore.sh "${dump}" 2>&1`], {
      cwd: repo,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, REAL_DOCKER: sh("bash", ["-c", "command -v docker"]), SERVICES: state, PGDB: copy, TMPDIR: work },
    });
    expect(out).toContain("banco restaurado");
    // What the product does not declare is listed at the end.
    expect(out).toContain("política zz_do_operador em");
    for (const t of odd) expect(psql(copy, `select count(*) from public.${t}`)).toBe("2");
    expect(psql(copy, "select count(*) from public.organizations where slug like 'porta-%'")).toBe("2");
    expect(psql(copy, "select has_schema_privilege('authenticated','public','usage')")).toBe("t");
    expect(marker()).toBe(false);
    psql("postgres", `drop database ${copy} with (force);`);
  }, 900_000);

  it("a restore's pending mark still refuses the version that does not know the door", async () => {
    installed("v0.9.0");
    writeFileSync(join(repo, ".arcanex-acesso-pendente"), "x/y\n\napp\n");
    const run = await update("v0.8.0");
    expect(run.status, run.out).toBe(3);
    expect(version()).toBe("v0.9.0");
    expect(marker()).toBe(true);
  }, 900_000);
});
