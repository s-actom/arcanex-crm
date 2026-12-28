/**
 * `ensure_encryption_key` (selfhost-kit/_common.sh) against the real schema. The two keys of the
 * database functions live in the database and in .env, and after a restore on another server the two
 * differ. The one in the database always stays, and what was encrypted has to open afterwards.
 * That no key is an argument of a process is pinned in tests/shell/reset-password.test.sh, and that
 * none reaches the log of the server in kit-database-step.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { kitClient, startKitClient, stopKitClient } from "../helpers/kit-bench";

const container = process.env.TEST_DB_CONTAINER as string;
const template = process.env.TEST_DB_TEMPLATE_UMA_APLICACAO as string;
if (!container || !template) throw new Error("run through `pnpm test:db`");

const DB = "inv_kit_keys";
const dir = mkdtempSync(join(tmpdir(), "kit-keys-"));
const env = join(dir, ".env");
const sql = (script: string, database = DB) =>
  execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", database, "-qtA", "-v", "ON_ERROR_STOP=1"], {
    input: script,
    encoding: "utf8",
  }).trim();
const quoted = (v: string) => `'${v.replaceAll("'", "''")}'`;

const A = "key-A-of-the-old-server-0123456789abcdef";
const B = "key-B-of-the-new-server-0123456789abcdef";
const C = "key-C-that-nobody-has-0123456789abcdefgh";
type Key = { name: string; variable: string; encrypt: (text: string) => void; opens: () => string };
/** Rows of the product, written with the function the product writes them with. */
const KEYS: Key[] = [
  {
    name: "cpf_key",
    variable: "CPF_ENCRYPTION_KEY",
    encrypt: (text) => sql(`with o as (insert into public.organizations (slug, legal_name, display_name) values ('inv-keys-' || substr(md5(random()::text), 1, 12), 'k', 'k') returning id)
      insert into public.contacts (organization_id, display_name, cpf_encrypted, cpf_hash)
      select id, 'keys', public.encrypt_cpf(${quoted(text)}), md5(${quoted(text)}) from o;`),
    opens: () => sql("select string_agg(extensions.pgp_sym_decrypt(cpf_encrypted, private.fn_cpf_key()), ',' order by created_at, id) from public.contacts where cpf_encrypted is not null;"),
  },
  {
    name: "nuvemshop_oauth_key",
    variable: "NUVEMSHOP_OAUTH_ENCRYPTION_KEY",
    encrypt: (text) => sql(`with o as (insert into public.organizations (slug, legal_name, display_name) values ('inv-keys-' || substr(md5(random()::text), 1, 12), 'k', 'k') returning id)
      insert into public.map_provider_credentials (organization_id, api_key_encrypted, api_key_last4)
      select id, public.fn_encrypt_oauth(${quoted(text)}), 'last' from o;`),
    opens: () => sql("select string_agg(public.fn_decrypt_oauth(api_key_encrypted), ',') from public.map_provider_credentials;"),
  },
];
const store = (key: Key, value: string | null) =>
  sql(`delete from private.app_secrets where name = '${key.name}';${value === null ? "" : `insert into private.app_secrets (name, value) values ('${key.name}', ${quoted(value)});`}`);
const stored = (key: Key) => sql(`select value from private.app_secrets where name = '${key.name}';`);

/** The function as the installer and the update call it; `before` is shell that runs first. */
function run(before = "", role = "postgres") {
  const done = spawnSync(
    "bash",
    ["-c", `set -euo pipefail; kit="$PWD/\${KIT_UNDER_TEST:-selfhost-kit}"; KIT_DIR="$kit"; source "$kit/_common.sh"; cd "${dir}"; load_env .env
      # Only the transport is replaced: the same client and flags, against the test database.
      psql_run(){ docker exec -i ${kitClient} psql -h 127.0.0.1 -U postgres -d ${DB} -c 'set role ${role}' -v ON_ERROR_STOP=1 -f - "$@"; }
      ${before}
      ensure_encryption_key .env`],
    { encoding: "utf8" },
  );
  const out = done.stdout + done.stderr;
  for (const secret of [A, B, C]) expect(out).not.toContain(secret);
  return { out, signal: done.signal, status: done.status };
}
/** What the rest of the kit reads from .env. */
const inEnv = (variable: string) =>
  spawnSync("bash", ["-c", `KIT_DIR="$PWD/selfhost-kit"; source selfhost-kit/_common.sh >/dev/null; load_env "${env}"; printf %s "\${${variable}:-}"`], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, NODE_ENV: "test" },
  }).stdout;
const writeEnv = (key: Key, value: string) =>
  writeFileSync(env, `# mine\nOTHER="a b"\n${KEYS.map((k) => `${k.variable}=${k === key ? value : "z".repeat(40)}`).join("\n")}\nLAST=1\n`, { mode: 0o600 });

beforeAll(() => {
  // The client of the server may be older: the one of 15 does not know \bind, which the kit uses.
  startKitClient();
  sql(`drop database if exists ${DB} with (force);`, "template1");
  sql(`create database ${DB} template ${template};`, "template1");
}, 120_000);
beforeEach(() => {
  sql("delete from public.contacts; delete from public.map_provider_credentials; delete from private.app_secrets;");
});
afterAll(() => {
  stopKitClient();
  sql(`drop database if exists ${DB} with (force);`, "template1");
  rmSync(dir, { recursive: true, force: true });
});

describe.each(KEYS)("ensure_encryption_key: $variable", (key) => {
  const CHANGED = new RegExp(`• ${key.variable}: `);

  /** The keys kept under another name, in .env and in the database. */
  const keptInEnv = () => [...readFileSync(env, "utf8").matchAll(new RegExp(`^${key.variable}_ANTES_\\d{14}="(.*)"$`, "gm"))].map((m) => m[1]);
  const keptInDatabase = () => sql(`select value from private.app_secrets where name like '${key.name}.antes-%' order by name;`);

  it("the database has a key: it stays, .env follows it, and the one .env had is kept there under another name", () => {
    store(key, A);
    key.encrypt("529");
    writeEnv(key, B);
    const { out } = run();
    expect(stored(key)).toBe(A);
    expect(key.opens()).toBe("529");
    expect(inEnv(key.variable)).toBe(A);
    expect([inEnv("OTHER"), inEnv("LAST")]).toEqual(["a b", "1"]);
    expect(statSync(env).mode & 0o777).toBe(0o600);
    expect(out).toMatch(CHANGED);
    expect(out).toMatch(new RegExp(`copie-a de ${key.variable}_ANTES_\\d{14} para ${key.variable}, no \\.env, e rode:  ARCANEX_CHAVE_DO_ENV=1 bash selfhost-kit/update\\.sh --force`));
    expect(keptInEnv()).toEqual([B]);
    const before = readFileSync(env, "utf8");
    expect(run().out).not.toMatch(CHANGED);
    expect(readFileSync(env, "utf8")).toBe(before);
  });

  it.each([["no key", null], ["a key the functions refuse", "short"]])("the database has %s: the one in .env goes in, and .env stays as it is", (_what, kept) => {
    store(key, kept);
    writeEnv(key, A);
    const before = readFileSync(env, "utf8");
    expect(run().out).not.toContain("⚠");
    expect(stored(key)).toBe(A);
    key.encrypt("529");
    expect(key.opens()).toBe("529");
    expect(readFileSync(env, "utf8")).toBe(before);
  });

  it("neither has one: a new one goes into both", () => {
    store(key, null);
    writeEnv(key, "");
    run();
    expect(stored(key)).toMatch(/^[0-9a-f]{64}$/);
    expect(inEnv(key.variable)).toBe(stored(key));
    expect(keptInEnv()).toEqual([]);
  });

  it.each([["the key was new", "", null], ["the database had its own", B, A]])("killed after the database and before .env, when %s: the next run finishes", (_what, mine, kept) => {
    store(key, kept);
    if (kept) key.encrypt("529");
    writeEnv(key, mine);
    const before = readFileSync(env, "utf8");
    expect(run(`set_env_var(){ case "$2" in ${key.variable}*) kill -9 $$ ;; esac; }`).signal).toBe("SIGKILL");
    expect(readFileSync(env, "utf8")).toBe(before);
    const decided = stored(key);
    expect(decided.length).toBeGreaterThan(31);
    run();
    expect([stored(key), inEnv(key.variable)]).toEqual([decided, decided]);
    expect(keptInEnv()).toEqual(mine ? [mine] : []);
    if (kept) expect(key.opens()).toBe("529");
  });

  it("two runs at the same time, each with a key of its own: both end with the same one", async () => {
    store(key, null);
    const both = ["first", "second"].map((name) => join(dir, name));
    both.forEach((file, i) => writeFileSync(file, `${key.variable}=${[A, B][i]}\n`, { mode: 0o600 }));
    // The first one stops before its commit until the second is waiting for it.
    const held = (file: string, wait: string) =>
      new Promise((done) => spawn("bash", ["-c", `KIT_DIR="$PWD/selfhost-kit"; source selfhost-kit/_common.sh; set -euo pipefail
        psql_run(){ sed "s/^commit;/${wait}commit;/" | docker exec -i ${kitClient} psql -h 127.0.0.1 -U postgres -d ${DB} -v ON_ERROR_STOP=1 -f - "$@"; }
        acertar_chave_de_cifra ${key.name} ${key.variable} "${file}"`], { stdio: "ignore", env: { PATH: process.env.PATH, NODE_ENV: "test" } }).on("close", done));
    const first = held(both[0]!, "do \\$w\\$ begin for i in 1..200 loop perform pg_stat_clear_snapshot(); exit when exists (select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'); perform pg_sleep(0.05); end loop; end \\$w\\$; ");
    while (!sql("select 1 from pg_stat_activity where datname = current_database() and query like 'do $w$%' and pid <> pg_backend_pid();")) await new Promise((r) => setTimeout(r, 50));
    expect(await Promise.all([first, held(both[1]!, "")])).toEqual([0, 0]);
    expect(stored(key)).toBe(A);
    for (const file of both) expect(readFileSync(file, "utf8")).toMatch(new RegExp(`^${key.variable}="?${A}"?$`, "m"));
    expect(readFileSync(both[1]!, "utf8")).toMatch(new RegExp(`_ANTES_\\d{14}="${B}"$`, "m"));
  }, 60_000);

  it("only when asked by name does the one in .env take the place of the database's, which is kept", () => {
    store(key, A);
    key.encrypt("529");
    store(key, B); // what an older kit did
    writeEnv(key, "short");
    expect(run("ARCANEX_CHAVE_DO_ENV=1").out).toContain(`• ${key.variable}: não troquei a chave do banco, porque a do .env está vazia ou tem menos de 32 caracteres.`);
    expect(stored(key)).toBe(B);
    writeEnv(key, A);
    const before = readFileSync(env, "utf8");
    const swapped = run("ARCANEX_CHAVE_DO_ENV=1").out;
    expect(swapped).not.toContain("⚠");
    const name = sql(`select name from private.app_secrets where name like '${key.name}.antes-%';`);
    expect(swapped).toContain(`• ${key.variable}: troquei a chave do banco pela do .env. A que estava no banco ficou guardada nele com o nome ${name}.`);
    expect(stored(key)).toBe(A);
    expect(key.opens()).toBe("529");
    expect(keptInDatabase()).toBe(B);
    expect(readFileSync(env, "utf8")).toBe(before);
    expect(run("ARCANEX_CHAVE_DO_ENV=1").out).toContain(`• ${key.variable}: não havia o que trocar.`);
    expect([stored(key), keptInDatabase()]).toEqual([A, B]);
  });

  it.each([["no key", null], ["a key the functions refuse", "none"]])("a key in .env that the functions refuse, over a database with %s: a new one goes in, and the short one is kept", (_what, kept) => {
    store(key, kept);
    writeEnv(key, "short");
    const { out } = run();
    expect(out).toContain(`• ${key.variable}: a chave do .env era curta demais (menos de 32 caracteres)`);
    expect(stored(key)).toMatch(/^[0-9a-f]{64}$/);
    expect(inEnv(key.variable)).toBe(stored(key));
    expect(out).not.toContain(stored(key));
    expect(keptInEnv()).toEqual(["short"]);
    key.encrypt("529");
    expect(key.opens()).toBe("529");
  });

  it("a key with quotes, spaces and dollars reaches .env as it is, and one with a line break never does", () => {
    const odd = `it's "one" \\ $HOME \`id\` | key of 40 characters`;
    store(key, odd);
    writeEnv(key, B);
    run();
    expect(inEnv(key.variable)).toBe(odd);
    store(key, `${A}\nLAST=2`);
    writeEnv(key, B);
    const before = readFileSync(env, "utf8");
    run();
    expect(readFileSync(env, "utf8")).toBe(before);
  });

  it("refused by the database: says so, and .env stays as it is", () => {
    store(key, A);
    writeEnv(key, B);
    const before = readFileSync(env, "utf8");
    const { out } = run("", "anon");
    expect(out).not.toContain("✓");
    expect(out.match(/⚠/g)).toHaveLength(2);
    expect(readFileSync(env, "utf8")).toBe(before);
  });
});
