/**
 * The whole restore.sh into an empty database, with copies made by the real backup.sh, cut while
 * the data goes in and while the access rules do. See tests/helpers/kit-bench.ts for what is real.
 */
import { execFileSync } from "node:child_process";
import { createCipheriv } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { database, difference, Installation, installModules, listing, modules, moduleTables, prelude, psql, renameColumns, type Run } from "../helpers/kit-bench";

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
/** As lib/crypto/aes_gcm.ts writes a secret of the screens; the key is only in .env. */
const AES_KEY = Buffer.alloc(32, 7).toString("base64");
const sealed = () => {
  const iv = Buffer.alloc(12, 1);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(AES_KEY, "base64"), iv);
  const text = Buffer.concat([cipher.update("a saved password", "utf8"), cipher.final()]);
  return [text, iv, cipher.getAuthTag()].map((b) => `'\\x${b.toString("hex")}'`).join(", ");
};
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
     create table public.aa_notes (id int); revoke all on public.aa_notes from anon, authenticated;
     create view public.zz_shop_open as select id from public.zz_shop; create sequence public.zz_tickets; create function public.zz_total() returns int language sql as 'select 1';
     revoke all on public.zz_shop_open, public.zz_tickets from anon, authenticated; revoke all on function public.zz_total() from public, anon, authenticated;
     ${ODD.map((t) => `create table public.${t} (id int); insert into public.${t} values (1), (2); alter table public.${t} enable row level security; revoke all on public.${t} from anon, authenticated;`).join("\n")}
     insert into private.app_secrets (name, value) values ('cpf_key', '${KEY}') on conflict (name) do update set value = excluded.value;
     insert into public.contacts (organization_id, display_name, cpf_encrypted, cpf_hash) select id, 'kit-cpf', public.encrypt_cpf('529'), 'x' from public.organizations where slug = 'kit-a';
     insert into private.app_secrets (name, value) values ('nuvemshop_oauth_key', '${SHOP_KEY}') on conflict (name) do update set value = excluded.value;
     insert into public.tenant_integrations (organization_id, provider, oauth_access_token_encrypted, webhook_secret_encrypted)
       select id, 'nuvemshop', public.fn_encrypt_oauth('shop-token'), public.fn_encrypt_oauth('s') from public.organizations where slug = 'kit-a';
     insert into public.platform_config (chave, eh_segredo, ciphertext, iv, tag) values ('KIT_TEST_SECRET', true, ${sealed()});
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
    // Who has no phones hears nothing of them, and gets no container of theirs.
    expect(kit.calls() + run.out).not.toMatch(/voice-agent/);
    // With no sessions in the copy WAHA stays as it is.
    expect(kit.calls()).not.toMatch(/stop waha/);
    expect(kit.wahaCreated()).toEqual([]);
    // What it says the product does not declare is only what is not of the product.
    const list = run.out.split("O produto não declara o que segue")[1]!.split("\n").slice(1).filter((l) => l.startsWith("    "));
    expect(list.filter((l) => !l.includes("zz_shop")), list.join("\n")).toEqual([]);
    expect(list.length).toBeGreaterThan(1);
    for (const t of ODD) expect(psql(DB, `select count(*) from public.${t}`), t).toBe("2");
  }, 600_000);

  it("a copy of an older kit: what the product does not declare comes back closed, and is named", async () => {
    ready();
    const run = await restore(olderCopy);
    ok(run);
    over(run);
    expect(psql(DB, "select has_table_privilege('authenticated', 'public.zz_shop', 'select') or has_table_privilege('anon', 'public.zz_shop', 'select')")).toBe("f");
    expect(psql(DB, "select has_table_privilege('authenticated', 'public.contacts', 'select')")).toBe("t");
    // The list of what the product does not declare is there to be read: only what somebody made by hand.
    const lines = run.out.split("\n");
    const after = (heading: string) => {
      const at = lines.findIndex((l) => l.includes(heading));
      expect(at, `${heading}\n${run.out}`).toBeGreaterThanOrEqual(0);
      const rest = lines.slice(at + 1);
      return rest.slice(0, rest.findIndex((l) => !l.startsWith("    "))).map((l) => l.trim());
    };
    expect(after("O produto não declara o que segue")).toEqual(["política zz_shop_all em zz_shop"]);
    // What was open to the sessions of the CRM is not any more, and only the operator knows what it was.
    expect(after("Esta cópia não traz permissões").sort()).toEqual(
      ["function zz_total()", "sequence zz_tickets", ...ODD.map((n) => `table ${n.replace("\n", " ")}`), "table aa_notes", "table zz_shop", "view zz_shop_open"].sort(),
    );
    const suggested = run.out.match(/Por exemplo: {2}grant select on (.+) to authenticated;/)?.[1];
    expect(psql(DB, `select relrowsecurity from pg_class where oid = to_regclass('${suggested?.replaceAll("'", "''")}')`), suggested).toBe("t");
  }, 600_000);

  // The function of a module closes its tables. `honorarios` grants nothing by itself: its tables
  // count on what any new one is granted, so being closed must not be all that is left of them.
  it.each(["in one go", "left half done"])("a copy of an older kit with modules that cannot be set up again, %s: the CRM is on, their tables closed, and as new once repaired", async (how) => {
    database(DB, SOURCE);
    installModules(DB);
    const [all, tables] = [modules(DB), moduleTables(DB)];
    expect(all.length).toBeGreaterThanOrEqual(10);
    const grants = () => psql(DB, `select c.relname, a.grantee::regrole, string_agg(a.privilege_type, ',' order by a.privilege_type) from pg_class c, aclexplode(c.relacl) a where c.relnamespace = 'public'::regnamespace and c.relname in (${tables}) and a.grantee <> c.relowner group by 1, 2 order by 1, 2::text`);
    const toSessions = () => psql(DB, `select count(*) from pg_class c, unnest(array['anon', 'authenticated']) r where c.relnamespace = 'public'::regnamespace and c.relname in (${tables}) and (has_any_column_privilege(r, c.oid, 'select, insert, update') or has_table_privilege(r, c.oid, 'delete, truncate'))`);
    const states = () => psql(DB, "select modulo || ' ' || estado from public.modulos_instalados order by modulo").split("\n");
    const suspended = [all.map((m) => `${m} suspenso`), "0"];
    const asNew = grants();
    expect(Number(toSessions())).toBeGreaterThan(10);
    renameColumns(DB, tables, true);
    const broken = join(kit.work, "db-broken.sql.gz");
    execFileSync("bash", ["-c", `set -o pipefail; docker exec ${container} pg_dump -U postgres --no-owner --no-privileges ${DB} | gzip > "$1"`, "_", broken]);

    ready();
    if (how === "in one go") {
      const run = await restore(broken);
      ok(run);
      for (const m of all) expect(run.out).toContain(`módulo opcional SUSPENSO: ${m}`);
      over(run);
    } else {
      await restore(broken, { CUT: RULES, CUT_WHEN: "before" });
      closed("banco");
      expect(toSessions()).toBe(String(tables.split(", ").length)); // as any new table: only the door is closed
      const run = await kit.update();
      ok(run);
      over(run);
      expect(run.out).toMatch(/Esta cópia não traz permissões[\s\S]*\n {4}table zz_shop\n/);
    }
    expect([states(), toSessions()]).toEqual(suspended);

    const still = await kit.update("--to v0.9.0 --force");
    ok(still);
    expect([states(), toSessions()]).toEqual(suspended);

    renameColumns(DB, tables, false);
    const healthy = await kit.update("--to v0.9.0 --force");
    ok(healthy);
    expect(healthy.out).not.toContain("SUSPENSO");
    expect(states()).toEqual(all.map((m) => `${m} ativo`));
    expect(grants()).toBe(asNew);
  }, 1_200_000);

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

  it("says whether the .env of this server opens what only the old one could, and what to do", async () => {
    const LOST = "não são as do servidor de onde veio a cópia. Por isso, isto deixou de funcionar";
    const UNKNOWN = "Não consegui saber se as chaves AI_CRED_AES_KEY e INTERNAL_SECRET";
    // Nothing can tell whether INTERNAL_SECRET is the right one: it is said in every case.
    const CODES = "Os códigos de recuperação da verificação em duas etapas só servem se o INTERNAL_SECRET do .env daqui for o do servidor de onde veio a cópia. Quem não o tiver deve pedir a cada pessoa que gere códigos novos";
    const told = (out: string) => {
      for (const what of ["as chaves de IA", "a conexão com o banco de dados externo", "a conta Resend, e a RESEND_API_KEY e a SMTP_PASS"]) expect(out).toContain(`    - ${what}`);
      expect(out).toMatch(/copie dele essas duas chaves para o \.env daqui e rode: {2}docker compose .* up -d/);
    };
    ready();
    kit.answers({ AI_CRED_AES_KEY: AES_KEY });
    const same = await restore(copy);
    ok(same);
    expect(same.out).not.toContain(LOST);
    expect(same.out).not.toContain(UNKNOWN);
    expect(same.out).toContain(CODES);

    ready();
    const other = Buffer.alloc(32, 9).toString("base64");
    kit.answers({ AI_CRED_AES_KEY: other });
    const different = await restore(copy);
    ok(different);
    expect(different.out).toContain(LOST);
    expect(different.out).toContain(CODES);
    told(different.out);
    for (const secret of [AES_KEY, other]) expect(same.out + different.out).not.toContain(secret);

    // With the app off there is nobody to ask: it does not say that all is well.
    ready();
    kit.answers({ AI_CRED_AES_KEY: AES_KEY });
    execFileSync("bash", ["-c", `for s in app worker; do echo 'exited 0.9.0' > "$1/services/$s"; done`, "_", kit.state]);
    const off = await restore(copy);
    expect(off.out).toContain(UNKNOWN);
    expect(off.out).toContain(CODES);
    expect(off.out).not.toContain(LOST);
    told(off.out);
  }, 900_000);

  it("a database that does not answer: before the load nothing changes, after it the screen says what it waits for and how to finish", async () => {
    ready();
    const before = kit.running();
    const early = await restore(copy, { DB_SILENT: "1" });
    expect(early.status, early.out).not.toBe(0);
    expect(early.out).toMatch(/Não consegui conferir se o banco .* está vazio: nada foi alterado\. O banco respondeu: .*connection to server failed/);
    expect([kit.record(), kit.running()]).toEqual(["", before]);

    const late = await restore(copy, { DB_SILENT: "*sessao-do-banco*" });
    expect(late.status, late.out).toBe(1);
    expect(late.out).toContain("Esperando o banco responder, cerca de 60 segundos no máximo.");
    expect(late.out).toContain("O banco esteve ocupado ou não respondeu. Nada mudou nele.");
    expect(late.out).toContain("Os dados entraram todos; faltam as regras de acesso.");
    closed("banco");
    const next = await kit.update();
    ok(next);
    over(next);
  }, 900_000);

  it("the copy ends saying what did not go in it", async () => {
    const ending = async () => {
      const run = await kit.run(`'${process.cwd()}/selfhost-kit/backup.sh'`);
      ok(run);
      return run.out.split("✓ backup concluído")[1];
    };
    ready();
    database(DB, SOURCE);
    const cloud = await ending();
    expect(cloud).toMatch(/Esta cópia NÃO leva o arquivo \.env\. Guarde uma cópia dele num lugar seu.* AI_CRED_AES_KEY e INTERNAL_SECRET só existem nele/);
    expect(cloud).toContain("Os anexos (fotos, documentos) NÃO foram na cópia");
    // With its own Supabase the attachments are in the copy: only the .env is missing.
    ready();
    database(DB, SOURCE);
    kit.withBundledSupabase("v0.9.0");
    mkdirSync(join(kit.repo, ".runtime/supabase/volumes/storage"), { recursive: true });
    const own = await ending();
    expect(own).toContain("Esta cópia NÃO leva o arquivo .env.");
    expect(own).not.toContain("NÃO foram na cópia");
  }, 600_000);

  it("with its own Supabase, a copy from before the limit of sign-in attempts locks nobody out", async () => {
    ready();
    kit.withBundledSupabase("v0.9.0");
    kit.brakeWas("true");
    const run = await restore(olderCopy);
    ok(run);
    expect(kit.brake()).toBe("true");
    expect(kit.lockedOut()).toBe("");

  }, 600_000);

  it.each([
    ["before it is known if the database has it", "*fn_limite_de_tentativas_do_auth(jsonb)*"],
    ["written down, before the login service starts with it", "compose up -d --no-deps auth"],
  ])("the limit of sign-in attempts, cut %s: the next run finishes that too", async (_, CUT) => {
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

  // It answers calls with the address of the database it was created with: left on, it would write them in the old one.
  describe("with the voice agent on", () => {
    const PHONES = [...RUNNING, "voice-agent 0.9.0"].sort();
    const phones = () => {
      ready();
      kit.installed("v0.9.0", { scheduler: "exited", "voice-agent": "running" });
    };
    const back = (run: Run) => {
      ok(run);
      expect(kit.running(), run.out).toEqual(PHONES);
      expect(kit.record()).toBe("");
    };
    const cut = async (env: Record<string, string>) => {
      const run = await restore(copy, env);
      expect(run.signal, run.out).toBe("SIGKILL");
      expect(kit.record()).toMatch(/^servicos=.*\bvoice-agent\b/m);
      expect(kit.running()).toEqual(["caddy 0.9.0", "waha 0.9.0"]);
    };

    it("stops before the load and is created again once the door is open", async () => {
      phones();
      back(await restore(copy));
      const calls = kit.calls().split("\n").map((c) => c.trim());
      const at = (what: RegExp) => calls.findIndex((c) => what.test(c));
      expect(at(/^compose .*stop voice-agent$/)).toBeGreaterThan(-1);
      expect(at(/^compose .*stop voice-agent$/)).toBeLessThan(at(/psql postgresql:\/\/x\/y$/));
      expect(at(/^compose .* up -d .*voice-agent/)).toBeGreaterThan(at(/-qtA -f -$/));
    }, 600_000);

    it("cut while the services stop: the same command finds what was on, the voice agent too", async () => {
      phones();
      const run = await restore(copy, { CUT: "compose * stop app*", CUT_WHEN: "after" });
      expect(run.signal, run.out).toBe("SIGKILL");
      expect(kit.record()).toMatch(/^servicos=app voice-agent worker/m);
      expect(kit.running()).not.toContain("app 0.9.0");
      back(await restore(copy));
    }, 600_000);

    it("cut while the data goes in: the same command, once the database is empty again, brings it back", async () => {
      phones();
      await cut({ CUT: LOAD, CUT_WHEN: "before" });
      database(DB, EMPTY);
      back(await restore(copy));
    }, 600_000);

    it.each(["cut by this kit", "cut by an older kit, which left it on and out of the record"])("cut while the access rules go in, %s: the update brings it back", async (who) => {
      phones();
      await cut({ CUT: RULES, CUT_WHEN: "before" });
      if (who !== "cut by this kit") {
        const record = join(kit.repo, ".arcanex-em-curso");
        writeFileSync(record, readFileSync(record, "utf8").replace(/ ?voice-agent/, ""));
        writeFileSync(join(kit.state, "services/voice-agent"), "running 0.9.0\n");
      }
      back(await kit.update());
    }, 600_000);
  });

  describe("the files of the copy", () => {
    let withFiles = "";
    const volumes = () => [join(kit.state, "volumes/arcanex-crm_waha-data"), join(kit.repo, ".runtime/supabase/volumes/storage")];
    const found = () => volumes().map((v) => (existsSync(v) ? readdirSync(v).sort() : []));
    beforeAll(() => {
      const dir = join(source.work, "with files");
      mkdirSync(dir);
      withFiles = join(dir, "db-20260101-000000.sql.gz");
      copyFileSync(copy, withFiles);
      for (const what of ["waha", "storage"]) {
        writeFileSync(join(dir, `${what}.json`), what);
        execFileSync("tar", ["czf", join(dir, `${what}-20260101-000000.tgz`), "-C", dir, `${what}.json`]);
      }
    });
    const prepared = () => {
      ready();
      kit.withBundledSupabase("v0.9.0");
      for (const v of volumes()) {
        rmSync(v, { recursive: true, force: true });
        mkdirSync(v, { recursive: true });
        writeFileSync(join(v, "of-before"), "");
      }
    };

    it.each([
      ["the WhatsApp sessions", "waha", "before", "restore.sh"],
      ["the WhatsApp sessions", "waha", "after", "update.sh"],
      ["the attachments", "storage", "before", "update.sh"],
      ["the attachments", "storage", "after", "restore.sh"],
    ])("cut at %s (%s, %s): everything stays off, and %s does only what is missing", async (_, what, when, command) => {
      prepared();
      const cut = await restore(`'${withFiles}'`, { CUT: `run * _ ${what}-*`, CUT_WHEN: when });
      expect(cut.signal, cut.out).toBe("SIGKILL");
      expect(kit.record()).toContain("etapa=ficheiros");
      expect(kit.running().filter((s) => /^(app|worker)/.test(s))).toEqual([]);
      // WhatsApp writes in its files all the time: off while they are changed, and until the CRM is on.
      expect(kit.running()).not.toContain("waha 0.9.0");
      const install = await kit.run("selfhost-kit/install.sh --yes");
      expect(install.status, install.out).not.toBe(0);
      expect(install.out).toContain("faltam arquivos da cópia");
      expect(kit.running().filter((s) => /^(app|worker)/.test(s))).toEqual([]);

      psql(DB, "update public.organizations set legal_name = 'not loaded again' where slug = 'kit-a'");
      const next = command === "update.sh" ? await kit.update() : await restore(`'${withFiles}'`);
      ok(next);
      expect(found()).toEqual([["waha.json"], ["storage.json"]]);
      expect(kit.record()).toBe("");
      expect(kit.running()).toEqual(expect.arrayContaining(["app 0.9.0", "waha 0.9.0", "worker 0.9.0"]));
      expect(psql(DB, "select legal_name from public.organizations where slug = 'kit-a'")).toBe("not loaded again");
      // Asked twice, an answer that comes only the second time would pass for an empty database.
      if (command === "restore.sh") expect(kit.calls().match(/tabelas-nossas/g)).toHaveLength(1);
    }, 600_000);

    it.each([
      ["the attachments", "waha", "restore.sh"],
      ["the attachments", "waha", "update.sh"],
      ["the WhatsApp sessions", "storage", "restore.sh"],
    ])("a copy with only %s (no %s): %s ends it, and what the copy does not have stays", async (_, missing, command) => {
      prepared();
      const there = missing === "waha" ? "storage" : "waha";
      const file = withFiles.replace("db-", `${missing}-`).replace(".sql.gz", ".tgz");
      renameSync(file, `${file}.away`);
      try {
        if (command === "restore.sh") ok(await restore(`'${withFiles}'`));
        else {
          expect((await restore(`'${withFiles}'`, { CUT: `run * _ ${there}-*` })).signal).toBe("SIGKILL");
          ok(await kit.update());
        }
      } finally {
        renameSync(`${file}.away`, file);
      }
      expect(found()).toEqual(missing === "waha" ? [["of-before"], ["storage.json"]] : [["waha.json"], ["of-before"]]);
      expect(kit.record()).toBe("");
      expect(kit.running()).toEqual(expect.arrayContaining(["app 0.9.0", "waha 0.9.0", "worker 0.9.0"]));
    }, 600_000);

    it("WAHA goes off before the CRM and comes back with it, so that what arrives waits in WhatsApp and not in its memory", async () => {
      prepared();
      ok(await restore(`'${withFiles}'`));
      const calls = kit.calls().split("\n").map((c) => c.trim());
      const stop = calls.findIndex((c) => /^compose .*stop waha$/.test(c));
      expect(stop).toBeGreaterThan(-1);
      expect(stop).toBeLessThan(calls.findIndex((c) => /^compose .*stop app /.test(c)));
      expect(calls.filter((c) => /up -d .*\bwaha\b/.test(c)).every((c) => /\bapp\b/.test(c))).toBe(true);
      expect(kit.running()).toContain("waha 0.9.0");
    }, 600_000);

    // An older kit left WAHA on, and out of its record.
    const wahaOnAndNotInTheRecord = () => {
      const record = join(kit.repo, ".arcanex-em-curso");
      writeFileSync(record, readFileSync(record, "utf8").replace(/^(servicos=.*?) *\bwaha\b/m, "$1"));
      expect(kit.record()).not.toMatch(/^servicos=.*waha/m);
      writeFileSync(join(kit.state, "services/waha"), "running 0.9.0\n");
    };
    it("cut as WAHA goes off, over a record without it: it comes back at the end", async () => {
      prepared();
      expect((await restore(`'${withFiles}'`, { CUT: "compose * stop app*" })).signal).toBe("SIGKILL");
      wahaOnAndNotInTheRecord();
      expect((await restore(`'${withFiles}'`, { CUT: "compose * stop waha", CUT_WHEN: "after" })).signal).toBe("SIGKILL");
      expect(kit.running()).not.toContain("waha 0.9.0");
      ok(await restore(`'${withFiles}'`));
      expect(kit.running()).toEqual(expect.arrayContaining(["app 0.9.0", "waha 0.9.0", "worker 0.9.0"]));
    }, 600_000);
    it("only the files are missing, over a record without WAHA: the update brings it back too", async () => {
      prepared();
      expect((await restore(`'${withFiles}'`, { CUT: "run * _ waha-*" })).signal).toBe("SIGKILL");
      wahaOnAndNotInTheRecord();
      ok(await kit.update());
      expect(found()).toEqual([["waha.json"], ["storage.json"]]);
      expect(kit.running()).toEqual(expect.arrayContaining(["app 0.9.0", "waha 0.9.0", "worker 0.9.0"]));
    }, 600_000);

    it.each(["update.sh", "restore.sh"])("cut while WhatsApp is off, and then %s with the .env on another database: WhatsApp is back too", async (command) => {
      prepared();
      const at = (project: string) => kit.answers({ SUPABASE_DB_URL: `postgresql://postgres.${project}:x@aws-0-eu-west-1.pooler.supabase.com:5432/postgres` });
      at("abcdefghijklmnopqrst");
      expect((await restore(`'${withFiles}'`, { CUT: "run * _ waha-*" })).signal).toBe("SIGKILL");
      expect(kit.running()).not.toContain("waha 0.9.0");
      database(DB, command === "update.sh" ? SOURCE : EMPTY);
      at("zyxwvutsrqponmlkjihg");
      ok(command === "update.sh" ? await kit.update() : await restore(copy));
      expect(kit.running()).toEqual(expect.arrayContaining(["app 0.9.0", "waha 0.9.0", "worker 0.9.0"]));
    }, 900_000);

    it("a file that is not there any more: it is named, everything stays off, and once it is back the same command ends", async () => {
      prepared();
      const waha = withFiles.replace("db-", "waha-").replace(".sql.gz", ".tgz");
      expect((await restore(`'${withFiles}'`, { CUT: "run * _ waha-*" })).signal).toBe("SIGKILL");
      renameSync(waha, `${waha}.away`);
      for (const next of [await restore(`'${withFiles}'`), await kit.update()]) {
        expect(next.status, next.out).toBe(1);
        expect(next.out).toContain(`Não consegui repor o arquivo ${waha}`);
        expect(next.out).toContain("ARCANEX_SEM_ARQUIVOS=1 bash selfhost-kit/update.sh");
        expect(kit.running()).not.toContain("waha 0.9.0");
        expect(kit.record()).toContain("etapa=ficheiros");
        expect(kit.running().filter((s) => /^(app|worker)/.test(s))).toEqual([]);
        expect(found()).toEqual([["of-before"], ["of-before"]]);
      }
      renameSync(`${waha}.away`, waha);
      ok(await restore(`'${withFiles}'`));
      expect(found()).toEqual([["waha.json"], ["storage.json"]]);
      expect(kit.record()).toBe("");
    }, 600_000);

    it("a file lost for good: the way out that the screen gives finishes without it, and keeps what was there", async () => {
      prepared();
      const waha = withFiles.replace("db-", "waha-").replace(".sql.gz", ".tgz");
      expect((await restore(`'${withFiles}'`, { CUT: "run * _ waha-*" })).signal).toBe("SIGKILL");
      renameSync(waha, `${waha}.away`);
      try {
        const run = await kit.update("", { ARCANEX_SEM_ARQUIVOS: "1" });
        ok(run);
        expect(run.out).toContain("Sigo sem as sessões do WhatsApp: conecte cada número de novo no CRM.");
      } finally {
        renameSync(`${waha}.away`, waha);
      }
      expect(found()).toEqual([["of-before"], ["storage.json"]]);
      expect(kit.record()).toBe("");
      expect(kit.running()).toEqual(expect.arrayContaining(["app 0.9.0", "waha 0.9.0", "worker 0.9.0"]));
    }, 600_000);

    it("when Docker cannot start the container it does not blame the file", async () => {
      prepared();
      const run = await restore(`'${withFiles}'`, { NO_ALPINE: "1" });
      expect(run.status, run.out).toBe(1);
      expect(run.out).toContain("O Docker não conseguiu usar a imagem alpine:3.20");
      expect(run.out).not.toContain("Não consegui repor o arquivo");
      expect(kit.record()).toContain("etapa=ficheiros");
      ok(await restore(`'${withFiles}'`));
      expect(found()).toEqual([["waha.json"], ["storage.json"]]);
    }, 600_000);

    it("stopped at the files, and then restore.sh into an empty project of the same region: that one is loaded, not taken for the other", async () => {
      prepared();
      const at = (project: string) => kit.answers({ SUPABASE_DB_URL: `postgresql://postgres.${project}:x@aws-0-eu-west-1.pooler.supabase.com:5432/postgres` });
      at("abcdefghijklmnopqrst");
      expect((await restore(`'${withFiles}'`, { CUT: "run * _ waha-*" })).signal).toBe("SIGKILL");
      expect(kit.record()).toContain("endereco=abcdefghijklmnopqrst@aws-0-eu-west-1.pooler.supabase.com:5432/postgres");
      database(DB, EMPTY);
      at("zyxwvutsrqponmlkjihg");
      const other = await restore(`'${withFiles}'`);
      ok(other);
      expect(other.out).not.toContain("O banco já está no lugar");
      expect(organizations()).toBe("2");
    }, 900_000);

    it("stopped at the files, and the same database emptied since: it is loaded again", async () => {
      prepared();
      expect((await restore(`'${withFiles}'`, { CUT: "run * _ waha-*" })).signal).toBe("SIGKILL");
      database(DB, EMPTY);
      const run = await restore(`'${withFiles}'`);
      ok(run);
      expect(run.out).not.toContain("O banco já está no lugar");
      expect(organizations()).toBe("2");
      expect(found()).toEqual([["waha.json"], ["storage.json"]]);
    }, 900_000);
  });

  // `public` was emptied and the same project went on: people kept entering after the copy.
  describe("back into the same project, whose accounts went on after the copy", () => {
    const [ALIVE, EMPTIED] = ["kit_restore_alive", "kit_restore_emptied"];
    /** What the login service has and the prelude leaves out, with its unique indexes. */
    const LOGIN = `create table auth.identities (id uuid primary key default gen_random_uuid(), provider_id text not null, user_id uuid not null references auth.users(id) on delete cascade,
        identity_data jsonb not null default '{}', provider text not null, email text generated always as (lower(identity_data ->> 'email')) stored, unique (provider_id, provider));
      alter table auth.mfa_factors add friendly_name text; create unique index on auth.mfa_factors (friendly_name, user_id) where trim(friendly_name) <> '';
      create table auth.refresh_tokens (id bigserial primary key, token varchar(255) unique, user_id varchar(255));
      create table auth.one_time_tokens (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade, token_hash text not null);
      alter table auth.users add recovery_token varchar(255) not null default '', add email_change_token_new varchar(255) not null default '';
      create table auth.flow_state (id uuid primary key default gen_random_uuid(), auth_code text);
      create table auth.sso_providers (id uuid primary key); create table auth.sso_domains (domain text primary key, sso_provider_id uuid not null references auth.sso_providers(id) on delete cascade);
      create schema side; create table side."Odd" (id bigserial); create sequence side.unused;`;
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const account = (n: number, name: string, factor = "") => `insert into auth.users (id, email) values ('${id(n)}', '${name}@example.com');
      insert into auth.identities (user_id, provider_id, provider) values ('${id(n)}', '${id(n)}', 'email');
      ${factor && `insert into auth.mfa_factors (id, user_id, status, friendly_name) values (gen_random_uuid(), '${id(n)}', 'verified', '${factor}');`}`;
    const token = (name: string) => `insert into auth.refresh_tokens (token, user_id) values ('${name}', '${id(1)}');`;
    const deleted = (n: number) => `delete from auth.mfa_factors where user_id = '${id(n)}'; delete from auth.users where id = '${id(n)}';`;
    const accounts = () => psql(DB, `select split_part(email, '@', 1) || ' ' || (select count(*) from auth.identities i where i.user_id = u.id) || ' ' || coalesce((select string_agg(friendly_name, ',' order by 1) from auth.mfa_factors f where f.user_id = u.id), '-')
      from auth.users u order by 1`).split("\n");
    const links = (db: string) => psql(db, "select conrelid::regclass || ' ' || conname from pg_constraint where confrelid = 'auth.users'::regclass and contype = 'f' order by 1");
    const COPIED = ["gone 1 phone of gone", "owner 1 phone", "seller 1 -"];
    let from: Installation;
    let theirs = "";
    const emptied = (since: string) => {
      database(DB, EMPTIED);
      kit.installed("v0.9.0", { scheduler: "exited" });
      psql(DB, since);
    };
    const counters = () => psql(DB, `select (select last_value from auth.refresh_tokens_id_seq), (select last_value from side."Odd_id_seq"), (select last_value::text || is_called from side.unused)`).split("|");
    /** What opens an account besides the account itself: sessions, links of an e-mail, and the login of a company. */
    const doors = (db = DB) => psql(db, `select string_agg(t, ' ' order by t) from (select token from auth.refresh_tokens union all select token_hash from auth.one_time_tokens
      union all select recovery_token || email_change_token_new from auth.users where recovery_token || email_change_token_new <> '' union all select auth_code from auth.flow_state union all select domain from auth.sso_domains) as x(t)`);
    const back = (run: Run) => {
      ok(run);
      over(run);
      expect(links(DB)).toBe(links(ALIVE));
      expect(psql(DB, `select count(*) from public.user_organizations where user_id in ('${id(1)}', '${id(2)}', '${id(3)}')`)).toBe("3");
    };
    beforeAll(async () => {
      database(ALIVE, SOURCE);
      const people = `${LOGIN} ${account(1, "owner", "phone")} ${account(2, "seller")} ${account(3, "gone", "phone of gone")} ${token("a")} ${token("b")} insert into side."Odd" select from generate_series(1, 3);
        insert into auth.one_time_tokens (user_id, token_hash) values ('${id(1)}', 'link'); update auth.users set recovery_token = 'reset', email_change_token_new = '-change' where id = '${id(3)}'; insert into auth.flow_state (auth_code) values ('code');
        insert into auth.sso_providers values ('${id(8)}'); insert into auth.sso_domains values ('company.example', '${id(8)}');`;
      database(EMPTIED, EMPTY);
      psql(EMPTIED, people);
      psql(ALIVE, `${people}
        insert into public.user_organizations (user_id, organization_id, role) select u.id, o.id, 'admin' from auth.users u, public.organizations o where o.slug = 'kit-a';`);
      from = new Installation(ALIVE);
      from.installed("v0.9.0");
      theirs = await from.copy();
    }, 600_000);
    afterAll(() => {
      for (const name of [ALIVE, EMPTIED]) psql("postgres", `drop database if exists ${name} with (force);`);
      from.remove();
    });

    it.each<[string, string, string[]]>([
      ["people entered", `${token("c")} ${token("d")} delete from auth.refresh_tokens where token = 'd'; insert into side."Odd" select from generate_series(1, 5);`, COPIED],
      ["there is a new account", account(4, "new", "phone of new"), [...COPIED.slice(0, 1), "new 1 phone of new", ...COPIED.slice(1)]],
      ["an account was deleted", deleted(3), COPIED],
      // As many of each as in the copy: a count sees nothing.
      ["one was deleted and another created", deleted(2) + account(4, "new"), ["gone 1 phone of gone", "new 1 -", "owner 1 phone", "seller 1 -"]],
      ["somebody has a second factor for the first time", `insert into auth.mfa_factors (id, user_id, status, friendly_name) values (gen_random_uuid(), '${id(2)}', 'verified', 'new phone');`, ["gone 1 phone of gone", "owner 1 phone", "seller 1 new phone"]],
      // The phone was lost: what the copy has would ask for it again.
      ["the owner changed the phone", `delete from auth.mfa_factors where user_id = '${id(1)}'; insert into auth.mfa_factors (id, user_id, status, friendly_name) values (gen_random_uuid(), '${id(1)}', 'verified', 'new phone');`, ["gone 1 phone of gone", "owner 1 new phone", "seller 1 -"]],
      // With a table empty, what the copy has in it would come in and open the accounts again.
      ["everybody signed out, the links were used and the login of the company was removed", "delete from auth.refresh_tokens; delete from auth.one_time_tokens; delete from auth.flow_state; delete from auth.sso_providers;", COPIED],
      ["a load was cut before anybody had a way to enter", "delete from auth.mfa_factors; delete from auth.identities;", COPIED],
    ])("%s: everybody can enter, and who is still there stays as they are now", async (_, since, now) => {
      emptied(since);
      const [before, open] = [counters(), doors()];
      const run = await restore(theirs);
      back(run);
      expect(counters()).toEqual(before);
      expect(doors()).toBe(open);
      expect(accounts()).toEqual(now);
      // Who left the company comes back too: it is said, by name.
      for (const [n, name] of [[2, "seller"], [3, "gone"]] as const) {
        expect(new RegExp(`voltaram com ela: ${name}@example\\.com\\.`).test(run.out), run.out).toBe(since.includes(deleted(n)));
      }
    }, 600_000);

    it("the same e-mail has another account now: says whose it is and loads nothing, and with that one gone the copy comes back", async () => {
      emptied(deleted(3) + account(4, "gone"));
      const run = await restore(theirs);
      expect(run.status, run.out).toBe(1);
      expect(run.out).toContain("gone@example.com");
      expect(psql(DB, "select count(*) from pg_class where relnamespace = 'public'::regnamespace")).toBe("0");
      expect(kit.record()).toBe("");
      expect(accounts()).toEqual(["gone 1 -", "owner 1 phone", "seller 1 -"]);
      psql(DB, deleted(4));
      back(await restore(theirs));
      expect(accounts()).toEqual(COPIED);
    }, 600_000);

    // psql ends the rows at `\.` and a carriage return too: what comes next in the file would run.
    // The third takes the check of the file away: restricted mode refuses the command by itself.
    it.each([
      ["a command of psql", "\\! printf 'IT %s' RAN >&2", ""],
      ["SQL", `insert into auth.users (id, email) values ('${id(9)}', 'intruder@example.com');`, ""],
      ["a command of psql that the check of the file misses", "\\! printf 'IT %s' RAN >&2", "    dentro && /^\\\\\\.\\r$/ {"],
    ])("a tampered copy with %s where the accounts are: refused, nothing runs and nothing is written", async (_, hidden, check) => {
      const script = readFileSync(join(kit.repo, "selfhost-kit/restore.sh"), "utf8");
      expect(script).toContain(check);
      writeFileSync(join(kit.repo, "selfhost-kit/restore-tampered.sh"), check ? script.replace(check, "    0 {") : script, { mode: 0o755 });
      const text = gunzipSync(readFileSync(theirs)).toString("utf8");
      const tampered = text.replace(/^COPY auth\.users (\(.*\)) FROM stdin;\n([^]*?)\n\\\.\n/m, (_all, columns, rows) =>
        `COPY auth.users ${columns} FROM stdin;\n\\.\r\n${hidden}\nCOPY pg_temp.c_users ${columns} FROM stdin;\n${rows}\n\\.\n`);
      expect(tampered).toContain(hidden);
      const file = join(from.work, "db-tampered.sql.gz");
      writeFileSync(file, gzipSync(tampered));
      emptied(deleted(3));
      const run = await kit.run(`selfhost-kit/restore-tampered.sh ${file}`, {}, "RESTAURAR\n");
      expect(run.out).not.toContain("IT RAN");
      expect(accounts()).toEqual(["owner 1 phone", "seller 1 -"]);
      ok(run, 1);
      expect(run.out).toContain("traz comandos que um backup não tem");
      expect(psql(DB, "select count(*) from pg_class where relnamespace = 'public'::regnamespace")).toBe("0");
      expect(kit.record()).toBe("");
    }, 600_000);

    it("cut while the data goes in: who came back was already named, and the next run ends", async () => {
      emptied(deleted(3));
      const run = await restore(theirs, { CUT: LOAD });
      expect(run.signal, run.out).toBe("SIGKILL");
      expect(run.out).toContain("voltaram com ela: gone@example.com.");
      back(await restore(theirs));
      expect(accounts()).toEqual(COPIED);
    }, 600_000);

    it("the database does not say whether it has accounts: loads nothing, and the next run brings them all", async () => {
      emptied(deleted(2) + account(4, "new"));
      const run = await restore(theirs, { DB_SILENT: "*contas-vivas*" });
      ok(run, 1);
      expect(run.out).toContain("nada foi carregado");
      expect(psql(DB, "select count(*) from pg_class where relnamespace = 'public'::regnamespace")).toBe("0");
      expect(kit.record()).toBe("");
      back(await restore(theirs));
      expect(accounts()).toEqual(["gone 1 phone of gone", "new 1 -", "owner 1 phone", "seller 1 -"]);
    }, 600_000);

    it("into a new project it comes as it is in the copy", async () => {
      ready();
      psql(DB, LOGIN);
      const run = await restore(theirs);
      back(run);
      expect(accounts()).toEqual(COPIED);
      expect(counters()).toEqual(["2", "3", "1false"]);
      expect(doors()).toBe(doors(ALIVE));
      expect(run.out).not.toContain("gone@example.com");
    }, 600_000);

    // The accounts are in by then: without the record the next run would take them for a project that went on.
    it.each(["mfa_factors", "sso_domains"])("into a new project, cut before auth.%s: emptied and run again, nobody loses the second factor and nothing is missing", async (table) => {
      ready();
      psql(DB, LOGIN);
      expect((await restore(theirs, { CUT: `*COPY auth.${table} *` })).signal).toBe("SIGKILL");
      expect(psql(DB, `select (select count(*) from auth.identities), (select count(*) from auth.${table})`)).toBe("3|0");
      // Table by table: all at once needs more locks than a small database has.
      psql(DB, `do $$ declare t text; begin
          for t in select format('drop %s if exists %s cascade', case relkind when 'v' then 'view' when 'm' then 'materialized view' else 'table' end, oid::regclass)
            from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p', 'v', 'm') loop execute t; commit; end loop; end $$;
        drop schema public cascade; create schema public; grant usage on schema public to anon, authenticated, service_role;`);
      const run = await restore(theirs);
      back(run);
      expect(accounts()).toEqual(COPIED);
      expect(doors()).toBe(doors(ALIVE));
      expect(run.out).not.toContain("gone@example.com");
    }, 600_000);
  });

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

  // Realtime makes a table a day, and the login or the files of another Supabase version have columns of their own.
  it("into a Supabase whose own tables are not those of the copy: they stay as they are, and the rest comes back", async () => {
    ready();
    psql(DB, `create schema realtime authorization kit_operator; create schema _realtime authorization kit_operator; create schema objects authorization kit_operator;
      set role kit_operator; create table _realtime.tenants (id int); create table objects.buckets (id int); create table objects.files (id int);
      grant usage on schema realtime, _realtime, objects to kit_applies; grant all on objects.buckets, objects.files to kit_applies;`);
    const block = (table: string, columns: string, row: string) =>
      `CREATE TABLE ${table} (id integer);\n\nCOPY ${table} (${columns}) FROM stdin;\n${row}\\.\n\n`;
    const body = gunzipSync(readFileSync(copy)).toString("utf8");
    const at = body.indexOf("\nCOPY public.") + 1;
    const file = join(source.work, "db-other-supabase.sql.gz");
    writeFileSync(file, gzipSync(body.slice(0, at)
      + block("realtime.messages_2026_12_24", "id", "") + block("realtime.messages_2026_12_25", "id", "drop table public.contacts;\n")
      + block("_realtime.tenants", "id", "1\n") + block("objects.buckets", "id, \"type\"", "1\tx\n") + block("objects.files", "id", "7\n")
      + body.slice(at)));
    const run = await restore(file, { DB_USER: "kit_applies" });
    ok(run);
    over(run);
    // Restored by another account, which owns what it creates: that name aside, everything is as it was.
    const [here, there] = [DB, SOURCE].map((db) => listing(db).map((l) => l.replaceAll("kit_applies", "postgres")).filter((l) => !/realtime|objects/.test(l)).sort());
    expect(here).toEqual(there);
    expect(psql(DB, "select (select count(*) from objects.files) || ' ' || (select count(*) from objects.buckets) || ' ' || (select count(*) from _realtime.tenants)")).toBe("1 0 0");
    // Only what somebody may miss is named.
    expect(run.out).toMatch(/ficaram só na cópia: objects\.buckets\./);
  }, 600_000);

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
