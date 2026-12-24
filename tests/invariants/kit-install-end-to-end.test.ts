/**
 * The whole install.sh --yes over an empty database and over one that already has data, cut in the
 * middle of the database step. See tests/helpers/kit-bench.ts for what is real.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { database, Installation, picture, prelude, psql, type Run } from "../helpers/kit-bench";

const DB = "kit_install";
const EMPTY = "kit_install_empty";
/** The template with the baseline applied once more: what a database that already had it ends up as. */
const AGAIN = "kit_install_again";
const template = process.env.TEST_DB_TEMPLATE_UMA_APLICACAO as string;
const ALL = ["app 0.9.0", "caddy 0.9.0", "scheduler 0.9.0", "supabase-rest", "waha 0.9.0", "worker 0.9.0"];
const APPLY = "* -qtA -f -*";

let kit: Installation;
let applied: string;
const ready = (from: string, services: Record<string, string>) => {
  database(DB, from);
  psql(DB, "insert into auth.users (id, email) values (gen_random_uuid(), 'owner@example.com')");
  kit.installed("v0.9.0", services);
  kit.answers({
    DOMAIN: "crm.example.com",
    ACME_EMAIL: "owner@example.com",
    NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_x",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_x",
    ANTHROPIC_API_KEY: "sk-ant-x",
    OWNER_EMAIL: "owner@example.com",
    OWNER_PASSWORD: " eight or more ",
  });
};
const install = (env: Record<string, string> = {}): Promise<Run> => kit.run("selfhost-kit/install.sh --yes", env);

beforeAll(() => {
  psql("postgres", `drop database if exists ${EMPTY} with (force);`);
  psql("postgres", `create database ${EMPTY};`);
  psql(EMPTY, prelude());
  database(AGAIN, template);
  psql(AGAIN, readFileSync("supabase/baseline.sql", "utf8"));
  applied = picture(AGAIN);
  kit = new Installation(DB);
}, 300_000);
afterAll(() => {
  for (const name of [DB, EMPTY, AGAIN]) psql("postgres", `drop database if exists ${name} with (force);`);
  psql("postgres", "drop role if exists kit_installs; drop role if exists kit_other;");
  kit.remove();
});

describe("the whole install.sh", () => {
  it("an empty database: the schema goes in, the first account is created and everything starts", async () => {
    ready(EMPTY, { app: "exited", worker: "exited", scheduler: "exited", caddy: "exited", waha: "exited" });
    // A restore that once stopped halfway in this database, which is empty now: over with it.
    const mark = join(kit.repo, ".arcanex-em-curso-api");
    writeFileSync(mark, "quem=repor\netapa=carga\nendereco=x/y\nservicos=app\napi=\n");
    const run = await install();
    expect(run.status, run.out).toBe(0);
    expect(existsSync(mark)).toBe(false);
    expect(kit.running()).toEqual(ALL);
    expect(JSON.parse(kit.account())).toMatchObject({ email: "owner@example.com", password: " eight or more " });
    expect(kit.record()).toBe("");
  }, 600_000);

  const running = { scheduler: "exited" };
  const WAS = ["app 0.9.0", "caddy 0.9.0", "supabase-rest", "waha 0.9.0", "worker 0.9.0"];
  const data = () => psql(DB, "select count(*) from public.organizations where slug = 'kit-a'");
  const withData = () => {
    ready(template, running);
    psql(DB, "insert into public.organizations (slug, legal_name, display_name) values ('kit-a', 'A', 'A')");
  };
  const otherOwner = () => {
    psql("postgres", "drop role if exists kit_installs; drop role if exists kit_other; create role kit_other; create role kit_installs login createrole; grant postgres to kit_installs; grant authenticated to kit_installs with admin option;");
    psql(DB, "alter table public.contacts owner to kit_other");
  };

  // The .env still names the image of WAHA that the published version wrote. An update that failed
  // may have changed the container already.
  it.each([["the older one", true], ["already the new one", false]])("run again with the CRM off and WAHA %s: never created again before the CRM is on", async (_, older) => {
    ready(template, { app: "exited", worker: "exited", scheduler: "exited" });
    const now = kit.env("WAHA_IMAGE");
    kit.setEnv("WAHA_IMAGE", "devlikeapro/waha:latest-2026.10.1");
    if (older) writeFileSync(join(kit.state, "hash-waha"), "older\n");
    const run = await install();
    expect(run.status, run.out).toBe(0);
    expect(kit.wahaCreated(), run.out).toEqual(older ? ["app on, no page"] : []);
    if (older) expect(kit.wahaImage()).toBe(now);
    expect(kit.env("WAHA_IMAGE")).toContain(now);
  }, 600_000);

  it.each([["an empty database", EMPTY], ["one that already has data", template]])("with its own Supabase and %s: the limit of second factor attempts goes on", async (_, from) => {
    ready(from, { scheduler: "exited" });
    kit.withBundledSupabase("v0.9.0");
    kit.answers({ SUPABASE_INTERNAL_URL: "http://127.0.0.1:8000" });
    const run = await install();
    expect(run.status, run.out).toBe(0);
    expect(kit.brake()).toBe("true");
    expect(kit.lockedOut()).toBe("");
  }, 600_000);

  // The installer with its own Supabase, run again over an installation. `FAILS` stops the
  // install.sh at the database, which stays as it was.
  const again = (env: Record<string, string> = {}) =>
    kit.run("selfhost-kit/install-single-server.sh --domain crm.example.com", { SINGLE_SERVER_ALLOW_LOW_MEMORY: "1", APP_LOCALE: "pt-BR", ...env });
  const FAILS = { DB_USER: "kit_installs" };
  const installed = (brake: string, withFunction: boolean) => {
    withData();
    otherOwner();
    // The template may be older than the role of the login service: then it lacks the baseline's grants.
    psql(DB, withFunction ? "grant usage on schema public to supabase_auth_admin; grant execute on function public.fn_mfa_verification_attempt(jsonb) to supabase_auth_admin" : "drop function public.fn_mfa_verification_attempt(jsonb)");
    kit.withBundledSupabase("v0.9.0");
    kit.brakeWas(brake);
    writeFileSync(join(kit.repo, ".runtime/admin-credentials"), "OWNER_EMAIL=owner@example.com\nOWNER_PASSWORD=eight-or-more\n");
  };
  const has = () => psql(DB, "select to_regprocedure('public.fn_mfa_verification_attempt(jsonb)') is not null");
  const finishes = async () => {
    psql(DB, "alter table public.contacts owner to postgres");
    const run = await again();
    expect(run.status, run.out).toBe(0);
    expect([kit.brake(), has()]).toEqual(["true", "t"]);
  };
  it("run again with the limit of second factor attempts off: on at the end, and only then", async () => {
    installed("false", true);
    const stopped = await again(FAILS);
    expect(stopped.status, stopped.out).not.toBe(0);
    expect(kit.brake()).toBe("false");
    await finishes();
    expect(kit.lockedOut()).toBe("");
  }, 600_000);
  it("run again with the limit on and its function there: never goes off, even if the installer stops", async () => {
    installed("true", true);
    const stopped = await again(FAILS);
    expect(stopped.status, stopped.out).not.toBe(0);
    expect(kit.brake()).toBe("true");
    await finishes();
    expect(kit.brakes()).not.toContain("false");
  }, 600_000);
  it.each([["answering", ""], ["stopped until Supabase starts", "until-up"]])("run again with the limit on, over an old copy without its function, %s: people get in, even if the installer stops", async (_, DB_SILENT) => {
    installed("true", false);
    const stopped = await again({ ...FAILS, DB_SILENT });
    expect(stopped.status, stopped.out).not.toBe(0);
    expect([kit.brake(), has()]).toEqual(["false", "f"]);
    await finishes();
  }, 600_000);
  it("run again with the limit on and a database that never answers: it stays as it was, and says so", async () => {
    installed("true", true);
    const run = await again({ DB_SILENT: "1" });
    expect(run.status, run.out).not.toBe(0);
    expect(run.out).toContain("ficou como estava: não consegui ler o banco.");
    expect(kit.brake()).toBe("true");
    expect(kit.brakes()).not.toContain("false");
  }, 600_000);

  it("a database that already has data: nobody writes while the schema goes in, and the data stays", async () => {
    withData();
    const run = await install();
    expect(run.status, run.out).toBe(0);
    expect(run.out).toMatch(/este banco já tem o schema|this database already has the schema/);
    const calls = kit.calls().split("\n");
    const stop = calls.findIndex((c) => /stop .*app/.test(c));
    expect(stop).toBeGreaterThan(-1);
    expect(stop).toBeLessThan(calls.findIndex((c) => c.includes("-qtA -f -")));
    expect(data()).toBe("1");
    expect(kit.record()).toBe("");
    expect(kit.running()).toEqual(ALL);
  }, 600_000);

  it("over a database with a key of its own: the data still opens, and the key .env had is kept, also by the next run", async () => {
    withData();
    const key = "k".repeat(40);
    psql(DB, `insert into private.app_secrets (name, value) values ('cpf_key', '${key}') on conflict (name) do update set value = excluded.value;
      insert into public.contacts (organization_id, display_name, cpf_encrypted, cpf_hash) select id, 'c', public.encrypt_cpf('529'), 'x' from public.organizations where slug = 'kit-a'`);
    const mine = "m".repeat(40);
    appendFileSync(join(kit.repo, ".env"), `CPF_ENCRYPTION_KEY='${mine}'\n`);
    for (let i = 0; i < 2; i++) {
      const run = await install();
      expect(run.status, run.out).toBe(0);
      expect(psql(DB, "select extensions.pgp_sym_decrypt(cpf_encrypted, private.fn_cpf_key()) from public.contacts where display_name = 'c'")).toBe("529");
      expect(kit.env("CPF_ENCRYPTION_KEY")).toContain(key);
      expect(kit.file(".env").match(/^CPF_ENCRYPTION_KEY_ANTES_\d{14}="m{40}"$/gm)).toHaveLength(1);
      expect(kit.running()).toEqual(ALL);
    }
  }, 600_000);

  it.each(["before", "alive", "after"])("cut in the database step (%s): the next run finishes it, and nothing it says deletes data", async (when) => {
    withData();
    const run = await install({ CUT: APPLY, CUT_WHEN: when });
    expect(run.signal, run.out).toBe("SIGKILL");
    expect(kit.record()).toContain("quem=instalar");
    expect(kit.running()).toEqual(["caddy 0.9.0", "waha 0.9.0"]);
    const next = await install();
    expect(next.status, next.out).toBe(0);
    expect(run.out + next.out).not.toMatch(/drop schema|down -v|rm -rf|volume rm/i);
    expect(kit.record()).toBe("");
    expect(kit.running()).toEqual(ALL);
    expect(data()).toBe("1");
    expect(picture(DB)).toBe(applied);
  }, 600_000);

  it("the settings point again at the database of a restore that stopped halfway: only the update opens it", async () => {
    withData();
    writeFileSync(join(kit.repo, ".arcanex-em-curso-api"), "quem=repor\netapa=banco\nendereco=x/y\nservicos=app\napi=supabase-rest\n");
    const before = picture(DB);
    const running = kit.running();
    const run = await install();
    expect(run.status, run.out).not.toBe(0);
    expect(run.out).toContain("bash selfhost-kit/update.sh");
    expect(picture(DB)).toBe(before);
    expect(kit.running()).toEqual(running);
    expect(kit.record()).toContain("quem=repor");

    // The same, under the record of an installation that was cut over another database.
    writeFileSync(join(kit.repo, ".arcanex-em-curso-api"), "quem=repor\netapa=carga\nendereco=x/y\nservicos=app\napi=supabase-rest\n");
    writeFileSync(join(kit.repo, ".arcanex-em-curso"), "quem=instalar\netapa=banco\nservicos=app\n");
    const covered = await install();
    expect(covered.status, covered.out).not.toBe(0);
    expect(covered.out).toContain("Este banco está incompleto: não ligo o CRM nele.");
    expect(picture(DB)).toBe(before);
    expect(kit.running()).toEqual(running);
  }, 300_000);

  it("a proxy address that Caddy cannot read: nothing is touched and what runs keeps running", async () => {
    withData();
    appendFileSync(join(kit.repo, ".env"), "AUTH_TRUSTED_PROXIES='203.0.113.0/24, 10.0.0.300'\n");
    const before = [picture(DB), kit.file(".env")];
    const run = await install();
    expect(run.status, run.out).not.toBe(0);
    expect(run.out).toMatch(/AUTH_TRUSTED_PROXIES.*10\.0\.0\.300/);
    expect(kit.calls()).not.toMatch(/ up -d| stop |-qtA -f -/);
    expect([picture(DB), kit.file(".env")]).toEqual(before);
    expect(kit.running()).toEqual(WAS);
    expect(kit.record()).toBe("");
  }, 300_000);

  it("a table of the product that belongs to somebody else: named, untouched, and what ran comes back", async () => {
    withData();
    otherOwner();
    const before = picture(DB);
    const run = await install({ DB_USER: "kit_installs" });
    expect(run.status, run.out).not.toBe(0);
    expect(run.out).toContain("contacts (kit_other)");
    expect(run.out).not.toMatch(/drop schema|down -v|rm -rf|volume rm/i);
    expect(picture(DB)).toBe(before);
    expect(kit.record()).toBe("");
    expect(kit.running()).toEqual(WAS);
  }, 600_000);

  // Typed at the question, kept in the .env and sent to the login service: the same characters.
  // A small file stands in for the baseline: here only the account is under test.
  const typing = async (lines: string[], env: Record<string, string> = {}): Promise<Run> => {
    writeFileSync(join(kit.repo, "supabase/baseline.sql"), "set statement_timeout = 0;\ncreate table if not exists public.organizations (id uuid);\n");
    return kit.run("selfhost-kit/install.sh", env, `${lines.join("\n")}\n`);
  };
  const asking = () => {
    ready(template, running);
    kit.answers({ AI_PROVIDER: "anthropic", APP_NAME: "CRM", APP_LOCALE: "pt-BR", APP_ACCENT_HEX: "#112233", SUPPORT_EMAIL: "help@example.com", RESEND_API_KEY: "re_x", RESEND_FROM_EMAIL: "crm@example.com", OPENAI_API_KEY: "sk-x" });
    psql(DB, "delete from auth.users");
  };
  it.each([
    ["spaces at both ends", "  spaces at both ends  "],
    ["a tab", "with\ta tab\t"],
    ["quotes", `"double" and 'single'`],
    ["backslashes", "back\\slash\\t\\"],
    ["a dollar and a backtick", "$HOME `id` $(id)"],
    ["accents", "çãé àü ñ 100%"],
    ["exactly 72 bytes", `${"ã".repeat(35)}bc`],
  ])("the first account gets the password exactly as typed: %s", async (_what, password) => {
    asking();
    kit.answers({ OWNER_PASSWORD: "" });
    const run = await typing(["", "", password, "", "", "c", "", ""]);
    expect(run.status, run.out).toBe(0);
    expect(JSON.parse(kit.account()).password).toBe(password);
    expect(run.out).not.toContain(password.trim());
    // The next run takes it from the .env.
    const next = await kit.run("selfhost-kit/install.sh --yes", {});
    expect(next.status, next.out).toBe(0);
    expect(JSON.parse(kit.account()).password).toBe(password);
  }, 300_000);

  it("a password over 72 bytes is refused at the question, with the reason, and another is asked for", async () => {
    asking();
    kit.answers({ OWNER_PASSWORD: "" });
    const long = `${"ã".repeat(36)}b`;
    const run = await typing(["", "", long, "good enough", "", "", "c", "", ""]);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toMatch(/73 bytes/);
    expect(run.out).not.toContain(long);
    expect(JSON.parse(kit.account()).password).toBe("good enough");
  }, 300_000);

  it("a refused password that an earlier run kept: says why, asks for another and finishes", async () => {
    asking();
    const long = `${"ã".repeat(36)}b`;
    kit.answers({ OWNER_PASSWORD: long });
    const unattended = await kit.run("selfhost-kit/install.sh --yes", {});
    expect(unattended.status).not.toBe(0);
    expect(unattended.out).toMatch(/73 bytes/);
    const run = await typing(["", "", "good enough", "", "", "c", "", ""]);
    expect(run.status, run.out).toBe(0);
    expect(unattended.out + run.out).not.toContain(long);
    expect(JSON.parse(kit.account()).password).toBe("good enough");
  }, 300_000);

  it("Supabase finds the password too weak: says so, asks for another, and the .env keeps the one that worked", async () => {
    asking();
    kit.answers({ OWNER_PASSWORD: "password1" });
    const weak = { LOGIN_REFUSES: "password1" };
    const unattended = await kit.run("selfhost-kit/install.sh --yes", weak);
    expect(unattended.status).not.toBe(0);
    expect(unattended.out).toMatch(/recusou esta senha/);
    expect(unattended.out).not.toMatch(/service_role/);
    const run = await typing(["", "", "", "", "c", "another one"], weak);
    expect(run.status, run.out).toBe(0);
    expect(unattended.out + run.out).not.toMatch(/password1|another one/);
    expect(JSON.parse(kit.account()).password).toBe("another one");
    expect(readFileSync(join(kit.repo, ".env"), "utf8")).toContain('OWNER_PASSWORD="another one"');
  }, 300_000);
});
