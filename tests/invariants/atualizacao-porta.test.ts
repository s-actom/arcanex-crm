/**
 * reaplicar_com_a_porta_fechada (selfhost-kit/_common.sh) against a real
 * Postgres: the database of the installed version (07209adc89), with data, taken
 * to the current baseline. Only the transport to psql is replaced.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const container = process.env.TEST_DB_CONTAINER ?? "";
const OLD = "07209adc89";
const DB = "porta";
const dir = mkdtempSync(join(tmpdir(), "porta-"));

function psql(database: string, script: string, stop = true): string {
  return execFileSync(
    "docker",
    ["exec", "-i", container, "psql", "-U", "postgres", "-d", database, "-qAt", "-v", `ON_ERROR_STOP=${stop ? 1 : 0}`],
    { input: script, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 },
  ).trim();
}
const usage = () => psql(DB, "select has_schema_privilege('authenticated','public','usage')");
const marker = () => existsSync(join(dir, ".arcanex-acesso-pendente"));

/**
 * `corte` ends the run (SIGTERM) or loses the connection at one of the points of
 * the step; `semPoder` makes the closing statement a no-op, as on a hosted
 * database whose account does not own the schema.
 */
function step(opts: { corte?: string; semPoder?: boolean; plain?: boolean; install?: boolean; baseline?: string; tries?: number } = {}) {
  // update.sh runs the step and then releases the marker; install.sh has one call for both.
  const base = `"${opts.baseline ?? "$PWD/supabase/baseline.sql"}" "$PROJECT_DIR/banco.log" || rc=$?`;
  const script = `
    set -uo pipefail
    KIT_DIR="$PWD/selfhost-kit"; source "$KIT_DIR/_common.sh"
    PROJECT_DIR="${dir}"; SUPABASE_DB_URL=unused; BASELINE_TENTATIVAS=${opts.tries ?? 1}; BASELINE_ESPERA_S=1; SINGLE_SERVER=0; PARADOS=""
    dc() { :; }
    now() { python3 -c 'import time; print(int(time.time()*1000))'; }
    pg_container() {
      local file="" all
      while [ $# -gt 0 ]; do case "$1" in -i) shift ;; -v) file="\${2%%:*}"; shift 2 ;; -e) shift 2 ;; *) break ;; esac; done
      shift 3; all="$*"
      case "\${CORTE:-}:$all" in
        antes-de-fechar:*fechar-porta*|depois-de-aplicar:*conf-acesso*|antes-de-abrir:*abrir_porta*) kill -TERM $$; exit 143 ;;
      esac
      # The closing statement is dropped from the call, its questions are not.
      case "\${SEM_PODER:-}:$all" in 1:*fechar-porta*) set -- -qtA -c "select 't'" -c "select has_schema_privilege('authenticated','public','usage')" ;; esac
      case "\${CORTE:-}:$all" in
        depois-de-fechar:*fechar-porta*) docker exec -i "$TEST_DB_CONTAINER" psql -U postgres -d ${DB} "$@" >/dev/null; kill -TERM $$; exit 143 ;;
      esac
      if [ -n "$file" ]; then
        if [ "\${CORTE:-}" = uma-vez ] && [ ! -f "$PROJECT_DIR/caiu" ]; then
          : > "$PROJECT_DIR/caiu"; echo "psql: error: connection to server was lost" >&2; return 2
        fi
        if [ "\${CORTE:-}" = a-meio ]; then
          head -n "$(($(wc -l < "$file") / 2))" "$file" | docker exec -i -e PGAPPNAME=aplica "$TEST_DB_CONTAINER" psql -U postgres -d ${DB} -q >/dev/null 2>&1
          echo "psql: error: connection to server was lost" >&2; return 2
        fi
        docker exec -i -e PGAPPNAME=aplica "$TEST_DB_CONTAINER" psql -U postgres -d ${DB} -q < "$file"; return
      fi
      docker exec -i "$TEST_DB_CONTAINER" psql -U postgres -d ${DB} "$@"
    }
    t0=$(now); rc=0
    ${
      opts.plain
        ? 'reaplicar_baseline "$PWD/supabase/baseline.sql" "" || rc=$?'
        : opts.install
          ? `reaplicar_base_existente ${base}`
          : `reaplicar_com_a_porta_fechada ${base}
    [ "$rc" != 0 ] || encerrar_passo_do_banco "$([ -n "$ACESSO_REPROVADO" ] || echo 1)"`
    }
    printf 'RESULT rc=%s porta=%s reprovado=%s ms=%s\\n' "$rc" "\${PORTA_ESTADO:-}" "\${ACESSO_REPROVADO:-}" "$(($(now) - t0))"
    printf '%s\\n' "\${BASELINE_INESPERADO:-}"`;
  return new Promise<{ status: number | null; out: string }>((resolve) => {
    const child = spawn("bash", ["-c", script], {
      env: { ...process.env, CORTE: opts.corte ?? "", SEM_PODER: opts.semPoder ? "1" : "" },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (status) => resolve({ status, out }));
  });
}

/** Samples the door for as long as `run` lasts; returns [open, applying] pairs. */
async function sampled(run: () => Promise<{ status: number | null; out: string }>) {
  const sampler = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", DB, "-qAt"]);
  let out = "";
  sampler.stdout.on("data", (d) => (out += d));
  sampler.stdin.write(
    "set application_name='amostra';\n" +
      "select has_schema_privilege('authenticated','public','usage'), exists(select 1 from pg_stat_activity where application_name='aplica'), " +
      "coalesce((select string_agg(p.oid::regprocedure::text, ';') from pg_proc p where p.pronamespace = 'public'::regnamespace " +
      "and p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute')), '') \\watch 0.05\n",
  );
  const result = await run();
  psql("postgres", "select pg_terminate_backend(pid) from pg_stat_activity where application_name='amostra'");
  sampler.stdin.end();
  await new Promise((r) => sampler.on("close", r));
  const samples = out
    .split("\n")
    .filter((l) => /^[tf]\|[tf]\|/.test(l))
    .map((l) => ({ open: l[0] === "t", applying: l[2] === "t", functions: l.slice(4).split(";") }));
  // Definer functions the session may execute only while the file is half applied.
  const atRest = new Set([...(samples[0]?.functions ?? []), ...(samples.at(-1)?.functions ?? [])]);
  const transient = (open: boolean) =>
    new Set(samples.filter((s) => !open || s.open).flatMap((s) => s.functions.filter((f) => !atRest.has(f)))).size;
  return {
    result,
    total: samples.length,
    openWhileApplying: samples.filter((s) => s.open && s.applying).length,
    applying: samples.filter((s) => s.applying).length,
    reachable: transient(true),
    granted: transient(false),
  };
}

beforeAll(() => {
  const prelude = readFileSync("scripts/test-db.sh", "utf8")
    .split(/echo "==> prelude:.*\n/)[1]!
    .split(/psql_install <<'SQL'\n/)[1]!
    .split(/\nSQL\n/)[0]!;
  psql("postgres", `drop database if exists ${DB} with (force);`);
  psql("postgres", `create database ${DB};`);
  psql(DB, prelude);
  psql(DB, execFileSync("git", ["show", `${OLD}:supabase/baseline.sql`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
  psql(DB, "insert into public.organizations (slug, legal_name, display_name) values ('porta-a', 'A', 'A'), ('porta-b', 'B', 'B')");
}, 600_000);

afterAll(() => {
  psql("postgres", `drop database if exists ${DB} with (force);`);
  rmSync(dir, { recursive: true, force: true });
});

describe("the database step of an update keeps the door closed", () => {
  it("is never open while the old installation is upgraded, nor while it is reapplied", async () => {
    for (const round of ["upgrade", "reapply"]) {
      const run = await sampled(() => step());
      expect(run.result.out, round).toContain("RESULT rc=0 porta=aberta");
      expect(run.applying, round).toBeGreaterThan(5);
      expect(run.openWhileApplying, round).toBe(0);
      expect(run.reachable, round).toBe(0);
      expect(usage()).toBe("t");
      expect(marker()).toBe(false);
      console.log(round, run.total, "samples", run.applying, "applying", run.granted, "transient grants", run.reachable, "reachable", run.result.out.match(/ms=\d+/)?.[0]);
    }
    expect(psql(DB, "select count(*) from public.organizations where slug like 'porta-%'")).toBe("2");
  }, 900_000);

  it("control: the sampler does see a plain reapplication leaving the door open", async () => {
    const run = await sampled(() => step({ plain: true }));
    console.log("plain", run.total, "samples", run.applying, "applying", run.granted, "transient grants", run.reachable, "reachable");
    expect(run.openWhileApplying).toBeGreaterThan(0);
  }, 600_000);

  it.each(["antes-de-fechar", "depois-de-fechar", "a-meio", "depois-de-aplicar", "antes-de-abrir"])(
    "cut %s: the system stays marked off and the next run recovers alone",
    async (corte) => {
      const cut = await step({ corte });
      expect(cut.out).not.toContain("rc=0");
      expect(marker()).toBe(true);
      // Before the closing statement nothing of the baseline has been touched.
      if (corte !== "antes-de-fechar") expect(usage()).toBe("f");
      const next = await step();
      expect(next.out).toContain("RESULT rc=0 porta=aberta");
      expect(usage()).toBe("t");
      expect(marker()).toBe(false);
    },
    600_000,
  );

  it("one failed pass is tried again before the system is left off", async () => {
    const run = await step({ corte: "uma-vez" });
    expect(run.out).toContain("tento mais uma vez");
    expect(run.out).toContain("RESULT rc=0 porta=aberta");
    expect(usage()).toBe("t");
    expect(marker()).toBe(false);
  }, 600_000);

  it("a hosted database that refuses to close goes on as before and says so", async () => {
    const run = await step({ semPoder: true });
    expect(run.out).toContain("RESULT rc=0 porta=sem_poder");
    expect(run.out).toContain("NÃO fechei o acesso");
    expect(usage()).toBe("t");
    expect(marker()).toBe(false);
  }, 600_000);

  it("a table of the operator's without RLS warns and does not keep the door closed", async () => {
    psql(DB, "create table public.zz_do_operador(id int); grant select on public.zz_do_operador to authenticated;");
    const run = await step();
    expect(run.out).toContain("RESULT rc=0 porta=aberta reprovado=1");
    expect(usage()).toBe("t");
    expect(marker()).toBe(false);
    psql(DB, "drop table public.zz_do_operador;");
  }, 600_000);

  it("after a restore the failed check keeps the door closed", async () => {
    psql(DB, "create table public.zz_do_operador(id int); grant select on public.zz_do_operador to authenticated; revoke usage on schema public from public, anon, authenticated;");
    writeFileSync(join(dir, ".arcanex-acesso-pendente"), "db\n\napp\n");
    const run = await step();
    expect(run.out).toContain("RESULT rc=1 porta=fechada reprovado=1");
    expect(usage()).toBe("f");
    expect(marker()).toBe(true);
    psql(DB, "drop table public.zz_do_operador;");
  }, 600_000);

  it("install.sh over an existing database: never reachable, and a cut run is recovered by the next", async () => {
    const run = await sampled(() => step({ install: true }));
    expect(run.result.out).toContain("RESULT rc=0 porta=aberta");
    expect(run.applying).toBeGreaterThan(5);
    expect(run.openWhileApplying).toBe(0);
    expect(run.reachable).toBe(0);
    console.log("install", run.total, "samples", run.applying, "applying", run.granted, "transient grants", run.reachable, "reachable");

    const cut = await step({ install: true, corte: "a-meio" });
    expect(cut.out).toContain("RESULT rc=1 porta=fechada");
    expect(usage()).toBe("f");
    expect(marker()).toBe(true);
    const next = await step({ install: true });
    expect(next.out).toContain("RESULT rc=0 porta=aberta");
    expect(usage()).toBe("t");
    expect(marker()).toBe(false);
  }, 900_000);

  it("a forced deadlock (40P01) is retried and the update goes through", async () => {
    psql(DB, "create table public.zz_a(id int); create table public.zz_b(id int); alter table public.zz_a enable row level security; alter table public.zz_b enable row level security;");
    const file = join(dir, "with-deadlock.sql");
    writeFileSync(
      file,
      `${readFileSync("supabase/baseline.sql", "utf8")}\ndo $dl$ begin lock table public.zz_a; perform pg_sleep(3); lock table public.zz_b; end $dl$;\n`,
    );
    // Holds zz_b and asks for zz_a once the baseline holds it. Its own detector
    // waits longer, so the baseline is the one Postgres cancels.
    const other = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", DB, "-qAt"]);
    other.stdin.write("set deadlock_timeout = '120s'; begin; lock table public.zz_b;\n");
    const waiting = (async () => {
      while (psql(DB, "select count(*) from pg_locks where relation = 'public.zz_a'::regclass and mode = 'AccessExclusiveLock' and granted") === "0") {
        await new Promise((r) => setTimeout(r, 300));
      }
      other.stdin.write("lock table public.zz_a; commit;\n");
      other.stdin.end();
    })();
    const run = await step({ baseline: file, tries: 3 });
    await waiting;
    expect(run.out).toContain("deadlock detected");
    expect(run.out).toContain("passada 2 de 3");
    expect(run.out).toContain("RESULT rc=0 porta=aberta");
    expect(usage()).toBe("t");
    expect(marker()).toBe(false);
    psql(DB, "drop table public.zz_a, public.zz_b;");
  }, 900_000);

  /**
   * What the door does not hold: service_role and the owner (Storage, a hosted
   * Data API, a report, an integration). One statement per transaction over
   * three tables, then `pause` seconds.
   */
  function readers(pause: number) {
    const tables = ["organizations", "user_organizations", "contacts", "conversations", "messages", "crm_leads", "channel_sessions", "api_tokens"];
    const children = [0, 1, 2, 3].map((n) => {
      const statements = tables.map((t, i) => {
        const [b, c] = [tables[(i + n + 1) % tables.length], tables[(i + n + 3) % tables.length]];
        return `select (select count(*) from public.${t}) + (select count(*) from public.${b}) + (select count(*) from public.${c});\nselect pg_sleep(${pause});`;
      });
      const child = spawn("docker", ["exec", "-i", "-e", "PGAPPNAME=leitor", container, "psql", "-U", "postgres", "-d", DB, "-qAt"]);
      child.stdout.resume();
      child.stderr.resume();
      child.stdin.on("error", () => {});
      child.stdin.write(`${statements.join("\n")}\n`.repeat(5_000));
      return child;
    });
    return () => {
      psql("postgres", "select pg_terminate_backend(pid) from pg_stat_activity where application_name='leitor'");
      for (const child of children) child.kill();
    };
  }
  const passesOf = (out: string) => 1 + (out.match(/aplicando de novo/g)?.length ?? 0) + (out.includes("tento mais uma vez") ? 1 : 0);

  it("ten reapplications in a row go through with readers that keep coming", async () => {
    const stop = readers(1);
    const outcomes: string[] = [];
    try {
      for (let round = 1; round <= 10; round++) {
        const run = await step({ tries: 3 });
        outcomes.push(`${run.out.match(/RESULT rc=\d+/)?.[0]} passes=${passesOf(run.out)}`);
        expect(usage(), outcomes.join("; ")).toBe("t");
        expect(marker(), outcomes.join("; ")).toBe(false);
      }
      expect(psql(DB, "select count(*) from pg_stat_activity where application_name='leitor'")).toBe("4");
    } finally {
      console.log("readers", outcomes.join("; "));
      stop();
    }
    expect(outcomes.filter((o) => !o.startsWith("RESULT rc=0"))).toEqual([]);
  }, 3_000_000);

  it("readers that never pause: the passes are limited, the error is named, and the next run goes through", async () => {
    const stop = readers(0.01);
    let run;
    try {
      run = await step({ tries: 3 });
    } finally {
      stop();
    }
    console.log("never pause", run.out.match(/RESULT rc=\d+/)?.[0], "passes", passesOf(run.out));
    expect(passesOf(run.out)).toBeLessThanOrEqual(4);
    if (!run.out.includes("RESULT rc=0")) {
      expect(run.out).toContain("RESULT rc=1");
      expect(run.out).toMatch(/deadlock detected|lock timeout/);
      expect(marker()).toBe(true);
    }
    const after = await step();
    expect(after.out).toContain("RESULT rc=0 porta=aberta");
    expect(usage()).toBe("t");
    expect(marker()).toBe(false);
  }, 3_000_000);
});
