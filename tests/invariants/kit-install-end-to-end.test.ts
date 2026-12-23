/**
 * The whole install.sh --yes over an empty database and over one that already has data, cut in the
 * middle of the database step. See tests/helpers/kit-bench.ts for what is real.
 */
import { readFileSync } from "node:fs";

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
    const run = await install();
    expect(run.status, run.out).toBe(0);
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

  it("a table of the product that belongs to somebody else: named, untouched, and what ran comes back", async () => {
    withData();
    psql("postgres", "drop role if exists kit_other; create role kit_other;");
    psql(DB, "alter table public.contacts owner to kit_other; create role kit_installs login createrole; grant postgres to kit_installs; grant authenticated to kit_installs with admin option;");
    const before = picture(DB);
    const run = await install({ DB_USER: "kit_installs" });
    expect(run.status, run.out).not.toBe(0);
    expect(run.out).toContain("contacts (kit_other)");
    expect(run.out).not.toMatch(/drop schema|down -v|rm -rf|volume rm/i);
    expect(picture(DB)).toBe(before);
    expect(kit.record()).toBe("");
    expect(kit.running()).toEqual(WAS);
  }, 600_000);
});
