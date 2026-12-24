/**
 * THE FENCE OF THE COPIES. A seller restricted by "Hide other sellers' contacts" read contact data through tables
 * that copy it and carry no rule (9850). Every table or view a session reads without the rule needs a written
 * reason in `copias-sem-regra.ts`, so a new copy turns this red.
 */
import { describe, expect, it } from "vitest";

import { OPEN, REASONS, UNPROVEN } from "./copias-sem-regra";
import { sql } from "./gov-helpers";

const SEM_REGRA = `select c.relname from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m')
    and has_any_column_privilege('authenticated', c.oid, 'select')
    and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
      and p.cmd in ('SELECT','ALL') and p.qual ~ 'escondid|fn_contact_scope|fn_can_see|fn_pode_ver|fn_conversa_visivel|_meus')
  order by 1;`;
/** Listed for this branch; the rule of 9849 takes them out of the query, and then out of OPEN. */
const DE_OUTRA_MIGRACAO = ["people", "company_people"];

const semRegra = () => sql(SEM_REGRA).split("\n");
const escritos = Object.keys({ ...REASONS, ...UNPROVEN, ...OPEN });

describe("tables and views read without the hidden-contact rule", () => {
  it("each one has a written reason", () => {
    expect(semRegra().filter((t) => !escritos.includes(t))).toEqual([]);
  });

  it("no entry outlives its table", () => {
    const agora = semRegra();
    expect(escritos.filter((t) => !agora.includes(t) && !DE_OUTRA_MIGRACAO.includes(t))).toEqual([]);
  });

  it("a new copy without the rule turns it red", () => {
    sql(`create table public.sonda_copia (organization_id uuid, texto text); grant select on public.sonda_copia to authenticated;`);
    try {
      expect(semRegra().filter((t) => !escritos.includes(t))).toEqual(["sonda_copia"]);
    } finally {
      sql(`drop table public.sonda_copia;`);
    }
  });
});
