/**
 * 9802 — EVERY ORGANIZATION TABLE THE SESSION CAN WRITE DECLARES A MINIMUM ROLE.
 *
 * The fence (`cerca-papel-minimo.sql`) runs with every optional module provisioned:
 * a table that ships without a declared role turns this file red. The negative
 * control proves the fence can fail.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const CERCA = readFileSync(path.join(__dirname, "cerca-papel-minimo.sql"), "utf8");
const defeitos = () => sql(CERCA).split("\n").filter(Boolean);

// FIRST, before anything provisions: each file gets a fresh clone of the installed database, and provisioning
// re-applies the floor and re-closes `anon`, which would repair what a later appendix left open.
describe("a instalação tal como sai, antes de qualquer módulo", () => {
  it("a cerca não acusa nada (a regra das linhas mortas espera pelos módulos)", () => {
    expect(defeitos().filter((d) => !d.startsWith("linha morta na lista"))).toEqual([]);
  });
});

describe("papel mínimo por tabela", () => {
  beforeAll(() => {
    sql(`do $$ declare r record; begin
      for r in select proname from pg_proc
                where pronamespace = 'public'::regnamespace and proname like 'fn\\_%\\_provisionar' and pronargs = 0
                order by 1 loop
        execute format('select public.%I()', r.proname);
      end loop;
    end $$;`);
  });

  it("nenhuma tabela gravável pela sessão fica sem papel declarado", () => {
    expect(defeitos()).toEqual([]);
  });

  it("controlo negativo: uma tabela nova sem papel reprova, e declarar o papel resolve", () => {
    sql(`create table public.nova_sem_papel (id uuid primary key default gen_random_uuid(), organization_id uuid not null);
         select public.fn_proteger_modulo_provisionado();`);
    expect(defeitos()).toContain("sem papel minimo declarado: nova_sem_papel");
    sql(`select public.fn_definir_papel_minimo('nova_sem_papel', 'agent', 'agent', 'agent');`);
    expect(defeitos()).toEqual([]);
    sql(`drop table public.nova_sem_papel;`);
  });

  it("o piso é avaliado por conjunto, nunca por linha (salvo nas nove da 9788)", () => {
    const porLinha = sql(`
      select count(*) from pg_policy p
       where p.polname like 'papel_minimo%'
         and coalesce(pg_get_expr(p.polwithcheck, p.polrelid), pg_get_expr(p.polqual, p.polrelid))
             ~ 'fn_role_at_least\\(organization_id'
         and p.polrelid::regclass::text not in ('contacts','messages','demandas','demanda_conversas',
             'contact_field_proposals','crm_lead_reactivations','crm_lead_scores','crm_lead_risk_states','meta_templates');`);
    expect(porLinha).toBe("0");
    expect(Number(sql(`select count(*) from pg_policy where polname like 'papel_minimo%'
      and coalesce(pg_get_expr(polwithcheck, polrelid), pg_get_expr(polqual, polrelid)) ~ 'fn_orgs_com_papel';`))).toBeGreaterThan(100);
  });

  it("a única tabela que o viewer escreve é a das inscrições de notificação", () => {
    expect(sql(`select string_agg(distinct p.polrelid::regclass::text, ',') from pg_policy p
      where p.polname like 'papel_minimo%'
        and coalesce(pg_get_expr(p.polwithcheck, p.polrelid), pg_get_expr(p.polqual, p.polrelid)) ~ '''viewer''';`))
      .toBe("push_subscriptions");
  });
});
