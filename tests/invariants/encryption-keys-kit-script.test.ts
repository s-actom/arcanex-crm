/**
 * `ensure_encryption_key` (selfhost-kit/_common.sh) against the real schema. The two keys of the
 * database functions live in the database and in .env, and after a restore on another server the two
 * differ. Which one stays is decided by what it opens, and what was encrypted has to open afterwards.
 * That no key is an argument of a process is pinned in tests/shell/reset-password.test.sh, and that
 * none reaches the log of the server in kit-database-step.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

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
      # Only the transport is replaced: the same flags, against the test database.
      psql_run(){ docker exec -i ${container} psql -U postgres -d ${DB} -c 'set role ${role}' -v ON_ERROR_STOP=1 -f - "$@"; }
      ${before}
      ensure_encryption_key .env
      ! declare -F dizer_chaves_por_resolver >/dev/null || dizer_chaves_por_resolver || true`],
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
    env: { PATH: process.env.PATH },
  }).stdout;
const writeEnv = (key: Key, value: string) =>
  writeFileSync(env, `# mine\nOTHER="a b"\n${KEYS.map((k) => `${k.variable}=${k === key ? value : "z".repeat(40)}`).join("\n")}\nLAST=1\n`, { mode: 0o600 });

beforeAll(() => {
  sql(`drop database if exists ${DB} with (force);`, "template1");
  sql(`create database ${DB} template ${template};`, "template1");
}, 120_000);
beforeEach(() => {
  sql("delete from public.contacts; delete from public.map_provider_credentials; delete from private.app_secrets where name in ('cpf_key', 'nuvemshop_oauth_key');");
});
afterAll(() => {
  sql(`drop database if exists ${DB} with (force);`, "template1");
  rmSync(dir, { recursive: true, force: true });
});

describe.each(KEYS)("ensure_encryption_key: $variable", (key) => {
  const CHANGED = new RegExp(`• ${key.variable}: `);

  it("the database's key opens the data: it stays, .env takes it, and it is said", () => {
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
    const before = readFileSync(env, "utf8");
    expect(run().out).not.toMatch(CHANGED);
    expect(readFileSync(env, "utf8")).toBe(before);
    expect(key.opens()).toBe("529");
  });

  it("only the key in .env opens the data: it goes into the database, and .env stays as it is", () => {
    store(key, A);
    key.encrypt("529");
    store(key, B);
    writeEnv(key, A);
    const before = readFileSync(env, "utf8");
    run();
    expect(stored(key)).toBe(A);
    expect(key.opens()).toBe("529");
    expect(readFileSync(env, "utf8")).toBe(before);
  });

  it.each([["another key", B], ["no key", null]])("neither opens the data, with %s in the database: writes nothing and says what is missing", (_what, kept) => {
    store(key, C);
    key.encrypt("529");
    store(key, kept);
    writeEnv(key, A);
    const before = readFileSync(env, "utf8");
    const { out } = run();
    expect(stored(key)).toBe(kept ?? "");
    expect(readFileSync(env, "utf8")).toBe(before);
    expect(out).toContain(`⚠ ${key.variable}: `);
    expect(out).toContain(`private.app_secrets, linha ${key.name}`);
    expect(out.match(/✓/g)).toHaveLength(1); // the other key

    writeEnv(key, C); // what the message asks for
    expect(run().out).not.toContain("⚠");
    expect(key.opens()).toBe("529");
  });

  it("each key opens a part: neither gives way to the other", () => {
    store(key, A);
    key.encrypt("529");
    store(key, B);
    key.encrypt("841");
    writeEnv(key, A);
    const before = readFileSync(env, "utf8");
    expect(run().out).toContain(`⚠ ${key.variable}: `);
    expect(stored(key)).toBe(B);
    expect(readFileSync(env, "utf8")).toBe(before);
  });

  it("nothing encrypted yet: the database's key, else the one in .env, else a new one", () => {
    store(key, A);
    writeEnv(key, B);
    run();
    expect([stored(key), inEnv(key.variable)]).toEqual([A, A]);

    store(key, null);
    writeEnv(key, B);
    run();
    expect([stored(key), inEnv(key.variable)]).toEqual([B, B]);

    store(key, null);
    writeEnv(key, "");
    run();
    expect(stored(key)).toMatch(/^[0-9a-f]{64}$/);
    expect(inEnv(key.variable)).toBe(stored(key));
  });

  it.each([["the key was new", "", null], ["the database's opens the data", B, A]])("killed after the database and before .env, when %s: the next run finishes", (_what, mine, kept) => {
    store(key, kept);
    if (kept) key.encrypt("529");
    writeEnv(key, mine);
    const before = readFileSync(env, "utf8");
    expect(run(`set_env_var(){ [ "$2" != ${key.variable} ] || kill -9 $$; }`).signal).toBe("SIGKILL");
    expect(readFileSync(env, "utf8")).toBe(before);
    const decided = stored(key);
    expect(decided.length).toBeGreaterThan(31);
    run();
    expect([stored(key), inEnv(key.variable)]).toEqual([decided, decided]);
    if (kept) expect(key.opens()).toBe("529");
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
