/**
 * 9853 — `fn_apagar_contato_com_historico` runs with the owner's rights (9792), so it has to ask by itself what RLS
 * asked before: a record hidden from the seller (9845), a merged duplicate that follows one, and a colleague's
 * personal contact (9795) cannot be deleted by naming them.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { countAs, GOV_ADMIN, GOV_AGENT_A, GOV_AGENT_B, GOV_ORG, seedGov, sql } from "./gov-helpers";

const id = (n: number) => `98530000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const [DO_B, FUNDIDO_NO_DO_B, PESSOAL_DO_B, PESSOAL_DO_A, DO_A] = [1, 2, 3, 4, 5].map(id) as [string, string, string, string, string];

const apaga = (quem: string, contacto: string) =>
  countAs(quem, `select public.fn_apagar_contato_com_historico('${contacto}', '${GOV_ORG}')::int;`);
const existe = (contacto: string) => sql(`select count(*) from public.contacts where id = '${contacto}';`).trim();

beforeAll(() => {
  seedGov();
  sql(`
    set session_replication_role = replica;
    insert into public.contacts (id, organization_id, name, created_by_user_id, is_merged_into, is_personal, personal_owner_user_id) values
      ('${DO_B}', '${GOV_ORG}', 'do B', '${GOV_AGENT_B}', null, false, null),
      ('${FUNDIDO_NO_DO_B}', '${GOV_ORG}', 'duplicado', null, '${DO_B}', false, null),
      ('${PESSOAL_DO_B}', '${GOV_ORG}', 'pessoal do B', '${GOV_AGENT_B}', null, true, '${GOV_AGENT_B}'),
      ('${PESSOAL_DO_A}', '${GOV_ORG}', 'pessoal do A', '${GOV_AGENT_A}', null, true, '${GOV_AGENT_A}'),
      ('${DO_A}', '${GOV_ORG}', 'do A', '${GOV_AGENT_A}', null, false, null);
    set session_replication_role = origin;
    insert into public.crm_leads (organization_id, pipeline_id, stage_id, title, owner_user_id, contact_id)
      select '${GOV_ORG}', s.pipeline_id, s.id, 'b', '${GOV_AGENT_B}', '${DO_B}'
        from public.crm_stages s where s.organization_id = '${GOV_ORG}' and not s.is_won and not s.is_lost limit 1;
    update public.organizations set settings = coalesce(settings, '{}'::jsonb)
      || '{"visibility_mode":"own","crm":{"esconder_contatos_de_outros_vendedores":true}}'::jsonb where id = '${GOV_ORG}';
  `);
});

describe("deleting by identifier", () => {
  it.each([
    ["a colleague's hidden contact", DO_B],
    ["a duplicate merged into it, with no creator of its own", FUNDIDO_NO_DO_B],
    ["a colleague's personal contact", PESSOAL_DO_B],
  ])("a seller cannot delete %s", (_nome, contacto) => {
    expect(apaga(GOV_AGENT_A, contacto)).toBe(0);
    expect(existe(contacto)).toBe("1");
  });

  it("neither can an administrator delete somebody's personal contact", () => {
    expect(apaga(GOV_ADMIN, PESSOAL_DO_B)).toBe(0);
    expect(existe(PESSOAL_DO_B)).toBe("1");
  });

  it("control: the seller deletes their own, personal included", () => {
    expect(apaga(GOV_AGENT_A, DO_A)).toBe(1);
    expect(apaga(GOV_AGENT_A, PESSOAL_DO_A)).toBe(1);
    expect([existe(DO_A), existe(PESSOAL_DO_A)]).toEqual(["0", "0"]);
  });
});
