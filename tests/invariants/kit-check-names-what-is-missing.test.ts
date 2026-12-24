/**
 * The kit's database step applies the baseline before it checks the rules, so it puts back in
 * silence what the database lacks. scripts/conferir-isolamento-do-kit.sh has to name it: a
 * baseline that leaves a rule out on its first pass would otherwise go through green.
 */
import { execFileSync, spawnSync } from "node:child_process";

import { afterAll, beforeAll, expect, it } from "vitest";

const container = process.env.TEST_DB_CONTAINER!;
const DB = "inv_kit_check";
const sql = (command: string, db = DB) =>
  execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", db, "-qtA", "-v", "ON_ERROR_STOP=1", "-c", command], { encoding: "utf8" }).trim();
const check = (before = "") => {
  const run = spawnSync("bash", ["-c", `${before} bash scripts/conferir-isolamento-do-kit.sh ${container} ${DB} 2>&1`], { encoding: "utf8" });
  return { status: run.status, out: run.stdout };
};

beforeAll(() => {
  sql(`drop database if exists ${DB} with (force)`, "template1");
  sql(`create database ${DB} template ${process.env.TEST_DB_TEMPLATE}`, "template1");
}, 120_000);
afterAll(() => {
  sql(`drop database if exists ${DB} with (force)`, "template1");
});

it("a database with everything passes, and stays as it was", () => {
  const run = check();
  expect(run.out).toMatch(/✓ kit deste checkout: [1-9]\d* regras declaradas/);
  expect(run.status).toBe(0);
  expect(sql(`select count(*) from pg_database where datname like '${DB}%'`)).toBe("1");
}, 240_000);

// The day a release carries this kit, its update.sh no longer has the check to cut out.
it("asks a release that has the function through the function", () => {
  const run = check(`export CONFERENCIA_KIT_RELEASE=v9.9.9
    git() { case "$3" in rev-parse) ;; show) cat selfhost-kit/update.sh ;; archive) tar -cf - selfhost-kit ;; esac; }
    export -f git;`);
  expect(run.out).toMatch(/✓ kit da última release \(v9\.9\.9\): [1-9]\d* regras declaradas/);
  expect(run.status).toBe(0);
}, 240_000);

it("names a policy the database lacks and a table whose row level security is off", () => {
  sql("drop policy crm_leads_select on public.crm_leads; alter table public.contacts disable row level security;");
  const run = check();
  expect(run.status).toBe(1);
  const mine = run.out.slice(run.out.indexOf("kit deste checkout"), run.out.indexOf("última release"));
  expect(mine.split("\n").filter((line) => line.includes("•")).map((line) => line.trim())).toEqual([
    "• crm_leads_select na tabela crm_leads",
    "• row level security na tabela contacts",
  ]);
}, 240_000);
