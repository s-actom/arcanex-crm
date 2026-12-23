/**
 * The whole restore.sh into an empty database, with copies made by the real backup.sh, cut while
 * the data goes in and while the access rules do. See tests/helpers/kit-bench.ts for what is real.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { database, difference, Installation, prelude, psql, type Run } from "../helpers/kit-bench";

const DB = "kit_restore";
const SOURCE = "kit_restore_src";
const EMPTY = "kit_restore_empty";
const container = process.env.TEST_DB_CONTAINER as string;
const template = process.env.TEST_DB_TEMPLATE_UMA_APLICACAO as string;
const RUNNING = ["app 0.9.0", "caddy 0.9.0", "supabase-rest", "waha 0.9.0", "worker 0.9.0"];
const LOAD = "*psql postgresql://x/y";
const RULES = "* -qtA -f -*";

let source: Installation;
let kit: Installation;
let copy = "";
let olderCopy = "";
const door = (who = "authenticated") => psql(DB, `select has_schema_privilege('${who}', 'public', 'usage')`);
const restore = (file: string, env: Record<string, string> = {}): Promise<Run> => kit.run(`selfhost-kit/restore.sh ${file}`, env, "RESTAURAR\n");
const ready = () => {
  database(DB, EMPTY);
  kit.installed("v0.9.0", { scheduler: "exited" });
};
/** Names that Postgres takes and that a script which splits text would lose. */
const ODD = ['"clientes (1)"', `"d'agua"`, '"a|b"', '"x""y"', '"linha\nnova"'];
const KEY = "key-that-came-in-the-copy-0123456789abcdef";
const SHOP_KEY = "shop-key-that-came-in-the-copy-0123456789";
/** What only the keys of the copy open: a CPF, and the connection to a shop. */
const opens = () => [
  psql(DB, "select extensions.pgp_sym_decrypt(cpf_encrypted, private.fn_cpf_key()) from public.contacts where display_name = 'kit-cpf'"),
  psql(DB, "select public.fn_decrypt_oauth(oauth_access_token_encrypted) from public.tenant_integrations where provider = 'nuvemshop'"),
];
const organizations = () => psql(DB, "select count(*) from public.organizations where slug like 'kit-%'");
const ok = (run: Run, status = 0) => expect(run.status, run.out).toBe(status);
const over = (run: Run) => {
  expect(run.out).not.toMatch(/unbound variable|command not found|syntax error|comando não encontrado/);
  expect(kit.record()).toBe("");
  expect(kit.running()).toEqual(RUNNING);
  expect(door()).toBe("t");
  expect(organizations()).toBe("2");
};
const closed = (stage: string) => {
  expect(kit.record()).toContain(`etapa=${stage}`);
  expect(kit.record()).toContain("servicos=app worker");
  expect(door()).toBe("f");
  expect(door("anon")).toBe("f");
  // The proxy and WhatsApp do not read this database: they stay as they were.
  expect(kit.running()).toEqual(["caddy 0.9.0", "waha 0.9.0"]);
};

beforeAll(async () => {
  psql("postgres", "drop role if exists kit_applies; drop role if exists kit_operator; create role kit_applies login createrole; grant postgres to kit_applies; grant authenticated to kit_applies with admin option; create role kit_operator;");
  psql("postgres", `drop database if exists ${EMPTY} with (force);`);
  psql("postgres", `create database ${EMPTY};`);
  psql(EMPTY, prelude());
  database(SOURCE, template);
  // As any installation that was updated once: a view of the calendar only then has every column.
  psql(SOURCE, readFileSync("supabase/baseline.sql", "utf8"));
  psql(
    SOURCE,
    `insert into public.organizations (slug, legal_name, display_name) values ('kit-a', 'A', 'A'), ('kit-b', 'B', 'B');
     create table public.zz_shop (id int); insert into public.zz_shop values (1); alter table public.zz_shop enable row level security;
     create policy zz_shop_all on public.zz_shop using (true); revoke all on public.zz_shop from anon, authenticated; grant select on public.zz_shop to authenticated;
     ${ODD.map((t) => `create table public.${t} (id int); insert into public.${t} values (1), (2); alter table public.${t} enable row level security; revoke all on public.${t} from anon, authenticated;`).join("\n")}
     insert into private.app_secrets (name, value) values ('cpf_key', '${KEY}') on conflict (name) do update set value = excluded.value;
     insert into public.contacts (organization_id, display_name, cpf_encrypted, cpf_hash) select id, 'kit-cpf', public.encrypt_cpf('529'), 'x' from public.organizations where slug = 'kit-a';
     insert into private.app_secrets (name, value) values ('nuvemshop_oauth_key', '${SHOP_KEY}') on conflict (name) do update set value = excluded.value;
     insert into public.tenant_integrations (organization_id, provider, oauth_access_token_encrypted, webhook_secret_encrypted)
       select id, 'nuvemshop', public.fn_encrypt_oauth('shop-token'), public.fn_encrypt_oauth('s') from public.organizations where slug = 'kit-a';
     insert into public.modulos_instalados (modulo, estado) values ('ouvidoria', 'ativo') on conflict (modulo) do update set estado = 'ativo';
     select public.fn_ouvidoria_provisionar();`,
  );
  source = new Installation(SOURCE);
  source.installed("v0.9.0");
  copy = await source.copy();
  olderCopy = join(source.work, "db-older.sql.gz");
  execFileSync("bash", ["-c", `set -o pipefail; docker exec ${container} pg_dump -U postgres --no-owner --no-privileges ${SOURCE} | gzip > "$1"`, "_", olderCopy]);
  kit = new Installation(DB);
}, 600_000);
afterAll(() => {
  for (const name of [DB, SOURCE, EMPTY]) psql("postgres", `drop database if exists ${name} with (force);`);
  psql("postgres", "drop role if exists kit_applies; drop role if exists kit_operator;");
  source.remove();
  kit.remove();
});

describe("the whole restore.sh", () => {
  it("brings the copy back with the same permissions, and what was running", async () => {
    ready();
    const run = await restore(copy);
    ok(run);
    over(run);
    expect(difference(DB, SOURCE)).toEqual([]);
    expect(run.out).toContain("banco restaurado");
    for (const t of ODD) expect(psql(DB, `select count(*) from public.${t}`), t).toBe("2");
  }, 600_000);

  it("a copy of an older kit: what the product does not declare comes back closed, and is named", async () => {
    ready();
    const run = await restore(olderCopy);
    ok(run);
    over(run);
    expect(psql(DB, "select has_table_privilege('authenticated', 'public.zz_shop', 'select') or has_table_privilege('anon', 'public.zz_shop', 'select')")).toBe("f");
    expect(psql(DB, "select has_table_privilege('authenticated', 'public.contacts', 'select')")).toBe("t");
    expect(run.out).toContain("política zz_shop_all em zz_shop");
  }, 600_000);

  it("on another server, whose .env has keys of its own: the update after it still opens what the copy brought", async () => {
    ready();
    const other = "key-of-the-new-server-0123456789abcdef0123";
    appendFileSync(join(kit.repo, ".env"), `CPF_ENCRYPTION_KEY=${other}\nNUVEMSHOP_OAUTH_ENCRYPTION_KEY=${other}\n`);
    ok(await restore(copy));
    const next = await kit.update("--to v0.9.1");
    ok(next);
    expect(opens()).toEqual(["529", "shop-token"]);
    const file = readFileSync(join(kit.repo, ".env"), "utf8");
    for (const [name, value] of [["CPF_ENCRYPTION_KEY", KEY], ["NUVEMSHOP_OAUTH_ENCRYPTION_KEY", SHOP_KEY]]) {
      expect(next.out).toContain(`• ${name}: `);
      expect(file).toContain(`${name}="${value}"`);
      expect(file).toMatch(new RegExp(`^${name}_ANTES_\\d{14}="${other}"$`, "m"));
    }
    for (const secret of [KEY, SHOP_KEY, other]) expect(next.out).not.toContain(secret);
  }, 900_000);

  it("where only `public` was emptied, the keys of the copy still come in, and no other is lost, not even by a load cut halfway", async () => {
    ready();
    const own = "key-this-database-already-had-0123456789ab";
    psql(DB, `create schema private; create table private.app_secrets (name text primary key, value text not null, updated_at timestamptz not null default now());
      insert into private.app_secrets (name, value) values ('cpf_key', '${own}'), ('nuvemshop_oauth_key', '${own}')`);
    const keys = () => psql(DB, "select value from private.app_secrets").split("\n").sort();
    expect((await restore(copy, { CUT: LOAD, CUT_WHEN: "before" })).signal).toBe("SIGKILL");
    expect(keys()).toEqual([own, own]);
    expect((await restore(copy, { CUT: LOAD, CUT_WHEN: "alive", CUT_AFTER_S: "3" })).signal).toBe("SIGKILL");
    expect(keys()).toEqual(expect.arrayContaining([own, own]));
    // What whoever starts over does: `public` empty again, and nothing else.
    psql(DB, "select format('drop table if exists public.%I cascade', tablename) from pg_tables where schemaname = 'public' \\gexec");
    expect(psql(DB, "select count(*) from pg_tables where schemaname = 'public'")).toBe("0");
    const run = await restore(copy);
    ok(run);
    over(run);
    expect(opens()).toEqual(["529", "shop-token"]);
    expect(keys()).toEqual(expect.arrayContaining([own, own, KEY, SHOP_KEY]));
  }, 900_000);

  it("with its own Supabase, a copy from before the limit of second factor attempts locks nobody out", async () => {
    ready();
    kit.withBundledSupabase("v0.9.0");
    kit.brakeWas("true");
    const run = await restore(olderCopy);
    ok(run);
    expect(kit.brake()).toBe("true");
    expect(kit.lockedOut()).toBe("");

  }, 600_000);

  it.each([
    ["before it is known if the database has it", "*fn_mfa_verification_attempt(jsonb)*"],
    ["written down, before the login service starts with it", "compose up -d --no-deps auth"],
  ])("the limit of second factor attempts, cut %s: the next run finishes that too", async (_, CUT) => {
    ready();
    kit.withBundledSupabase("v0.9.0");
    const cut = await restore(olderCopy, { CUT });
    expect(cut.signal, cut.out).toBe("SIGKILL");
    expect(kit.brake()).toBe("false");
    ok(await kit.run("selfhost-kit/update.sh"));
    expect(kit.brake()).toBe("true");
    expect(kit.lockedOut()).toBe("");
  }, 600_000);

  it("cut while the data goes in: nobody reads it, and neither the update nor the installer starts anything", async () => {
    ready();
    const run = await restore(copy, { CUT: LOAD, CUT_WHEN: "alive", CUT_AFTER_S: "1" });
    expect(run.signal, run.out).toBe("SIGKILL");
    closed("carga");
    for (const command of ["update.sh", "update.sh --to v0.9.1 --force", "install.sh --yes"]) {
      const next = await kit.run(`selfhost-kit/${command}`);
      expect(next.status, next.out).not.toBe(0);
      expect(next.out).toMatch(/Uma restauração não terminou|A restore did not finish/);
      closed("carga");
    }
    expect(kit.version()).toBe("v0.9.0");
  }, 600_000);

  it.each(["before", "alive", "after"])("cut while the access rules go in (%s): the update finishes it and only then opens", async (when) => {
    ready();
    const run = await restore(copy, { CUT: RULES, CUT_WHEN: when });
    expect(run.signal, run.out).toBe("SIGKILL");
    expect(kit.record()).toContain("etapa=banco");
    expect(kit.running()).toEqual(["caddy 0.9.0", "waha 0.9.0"]);
    if (when === "before") closed("banco");
    // An earlier try over this same database, already replaced by this one.
    if (when === "after") writeFileSync(join(kit.repo, ".arcanex-em-curso-api"), "quem=repor\netapa=carga\nendereco=x/y\nservicos=app\napi=supabase-rest\n");
    ok(await kit.update("--to v0.9.1 --force"), 3);
    expect(kit.version()).toBe("v0.9.0");
    const next = await kit.update();
    ok(next);
    over(next);
    expect(difference(DB, SOURCE)).toEqual([]);
  }, 900_000);

  it("cut while the access rules go in, with a copy that keeps other roles out: the update opens the door only as far as the copy did", async () => {
    const text = gunzipSync(readFileSync(copy)).toString("utf8");
    const everybody = /^GRANT USAGE ON SCHEMA public TO PUBLIC;\n/gim;
    expect(text).toMatch(everybody);
    const narrow = join(source.work, "db-narrow.sql.gz");
    writeFileSync(narrow, gzipSync(text.replace(everybody, "")));
    ready();
    expect((await restore(narrow, { CUT: RULES })).signal).toBe("SIGKILL");
    const next = await kit.update();
    ok(next);
    over(next);
    expect(door("public")).toBe("f");
  }, 600_000);

  it("a module's table that belongs to somebody else: named, still closed, and the update finishes it once it is put right", async () => {
    ready();
    const run = await restore(copy, { DB_USER: "kit_applies", BEFORE_APPLY: "alter table public.ouvidoria_manifestacoes owner to kit_operator" });
    ok(run, 1);
    expect(run.out).toContain("tabela do produto que pertence a outra conta do banco: ouvidoria_manifestacoes (kit_operator)");
    closed("banco");
    const again = await kit.update("", { DB_USER: "kit_applies" });
    expect(again.status, again.out).not.toBe(0);
    expect(again.out).toContain("ouvidoria_manifestacoes (kit_operator)");
    closed("banco");
    psql(DB, "alter table public.ouvidoria_manifestacoes owner to kit_applies");
    const next = await kit.update("", { DB_USER: "kit_applies" });
    ok(next);
    over(next);
    expect(psql(DB, "select count(*) from pg_policy where polrelid = 'public.ouvidoria_manifestacoes'::regclass and polname = 'mfa_session_proven'")).toBe("1");
  }, 900_000);

  it("runs nothing but the grants at the end of the file, and skips a role that does not exist here", async () => {
    const text = gunzipSync(readFileSync(copy)).toString("utf8");
    const changed = join(source.work, "db-changed.sql.gz");
    const end = "-- arcanex-acl: fim";
    writeFileSync(changed, gzipSync(text.replace(end, `GRANT USAGE ON SCHEMA public TO anon; drop table public.contacts;\n${end}`)));
    ready();
    const refused = await restore(changed);
    expect(refused.status, refused.out).not.toBe(0);
    expect(refused.out).toContain("traz comandos que um backup não tem");
    expect(psql(DB, "select count(*) from pg_tables where schemaname = 'public'")).toBe("0");
    expect(kit.running()).toEqual(RUNNING);

    writeFileSync(changed, gzipSync(text.replace(end, `GRANT USAGE ON SCHEMA public TO kit_no_such_role;\n${end}`)));
    const run = await restore(changed);
    ok(run);
    over(run);
  }, 900_000);
});
