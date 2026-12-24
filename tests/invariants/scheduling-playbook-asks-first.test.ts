import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const MIGRATION = readFileSync("supabase/migrations/20261223210000_9848_scheduling_playbook_asks_first.sql", "utf8");
const NEW = "a9ef31d320ca68bf0ca59079c43f54a6";
const OLD = "73c66800b7d64797252795b708b26cb3";
const org = (n: number) => `98480000-0000-4000-8000-00000000000${n}`;

/** Runs in one transaction, always undone, and returns the lines of the last query. */
function after(steps: string, query: string): string[] {
  const out = sql(`begin;
    insert into organizations (id, slug, legal_name, display_name) select ('98480000-0000-4000-8000-00000000000' || n)::uuid, 'org-9848-' || n, 'Org ' || n, 'Org ' || n from generate_series(1,4) n;
    ${steps}
    select '#' || x from (${query}) q(x);
    rollback;`);
  return out.split("\n").filter((l) => l.startsWith("#")).map((l) => l.slice(1));
}

/** A company's own copy, as installing the playbook leaves it. */
const install = (n: number, body: string) => `
  with v as (
    insert into skill_versions (organization_id, name, description, body, matcher)
    select '${org(n)}', 'agendamento', 'words of company ${n}', ${body}, '{"any_keywords":["mine"]}'::jsonb
      from skill_versions where organization_id is null and name = 'agendamento' and md5(body) = '${OLD}' limit 1
    returning id)
  insert into skill_pointers (organization_id, name, version_id) select '${org(n)}', 'agendamento', id from v;`;
const inUse = `
  select coalesce(p.organization_id::text, 'product') || '|' || md5(v.body) || '|' || v.description || '|' || v.matcher::text
    from skill_pointers p join skill_versions v on v.id = p.version_id
   where p.name = 'agendamento' and (p.organization_id is null or p.organization_id::text like '98480000%') order by 1`;

describe("the scheduling playbook asks before it promises a person (9848)", () => {
  it("a fresh install has the new text in use", () => {
    expect(after("", inUse).map((l) => l.split("|").slice(0, 2))).toEqual([["product", NEW]]);
  });

  it("an update reaches the copies nobody edited, with the company's own words around it, and no others", () => {
    const back = `update skill_pointers set version_id = (select id from skill_versions where organization_id is null and name = 'agendamento' and md5(body) = '${OLD}' limit 1) where organization_id is null and name = 'agendamento';`;
    const rows = after(`${back} ${install(1, "body")} ${install(2, "body || ' Edited by us.'")} ${MIGRATION}`, inUse).map((l) => l.split("|"));
    expect(rows.map(([who, md5]) => [who, md5 === NEW])).toEqual([[org(1), true], [org(2), false], ["product", true]]);
    expect(rows[0]!.slice(2)).toEqual(["words of company 1", '{"any_keywords": ["mine"]}']);
  });

  it("applied again it changes nothing, and a company that went back to the old text stays there", () => {
    const goBack = `update skill_pointers set version_id = (select id from skill_versions where organization_id = '${org(1)}' and md5(body) = '${OLD}') where organization_id = '${org(1)}';`;
    const [row] = after(`${install(1, "body")} ${MIGRATION} ${goBack} ${MIGRATION} ${MIGRATION}`, `
      select (select md5(v.body) from skill_pointers p join skill_versions v on v.id = p.version_id where p.organization_id = '${org(1)}')
        || '|' || (select count(*) from skill_versions where organization_id = '${org(1)}')
        || '|' || (select count(*) from skill_versions where organization_id is null and name = 'agendamento' and md5(body) = '${NEW}')`);
    expect(row).toBe(`${OLD}|2|1`);
  });

  it("a text that the operator put in the catalog stays", () => {
    const own = `with v as (insert into skill_versions (organization_id, name, description, body) values (null, 'agendamento', 'd', 'operator text') returning id)
      update skill_pointers p set version_id = v.id from v where p.organization_id is null and p.name = 'agendamento';`;
    expect(after(`${own} ${MIGRATION}`, inUse)[0]!.split("|")[1]).not.toBe(NEW);
  });
});
