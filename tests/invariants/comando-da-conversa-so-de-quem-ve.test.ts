/**
 * 9825 (S01) — `comando_da_conversa` / `automatico_da_conversa` ANSWER ONLY ABOUT
 * A CONVERSATION THE CALLER CAN SEE.
 *
 * Both are computed fields, so PostgREST only ever hands them RLS-filtered rows.
 * Here the row is built by hand (the case the functions did not guard), and the
 * answer must follow the `conversations_select` policy, branch by branch.
 */
import { beforeAll, describe, expect, it } from "vitest";

import {
  GOV_ADMIN, GOV_AGENT_A, GOV_AGENT_B, GOV_CONV_UNASSIGNED, GOV_MANAGER, GOV_ORG, GOV_VIEWER,
  lastLine, seedGov, sql,
} from "./gov-helpers";

const ESTRANHO = "98250000-0000-4000-8000-000000000001";
const SETOR = "98250000-0000-4000-8000-000000000002";
const PAPEIS = [GOV_VIEWER, GOV_AGENT_A, GOV_AGENT_B, GOV_MANAGER, GOV_ADMIN, ESTRANHO];
const MODOS = ["own", "own_and_unassigned", "own_and_sector", "all"] as const;

beforeAll(() => {
  seedGov();
  sql(`
    insert into auth.users (id, email) values ('${ESTRANHO}', 'estranho-9825@invariant.test') on conflict do nothing;
    insert into public.attendant_sectors (id, organization_id, name) values ('${SETOR}', '${GOV_ORG}', 'Setor 9825') on conflict do nothing;
    insert into public.attendant_sector_members (organization_id, sector_id, user_id)
      values ('${GOV_ORG}', '${SETOR}', '${GOV_AGENT_B}') on conflict do nothing;
  `);
});

/** Ids the session reads under RLS, then ids for which each function answers when handed every row. */
function visto(usuario: string, modo: string, preparo = ""): { pelaRls: string; comando: string; automatico: string } {
  const out = lastLine(
    sql(`
      begin;
      ${preparo}
      update public.organizations set settings = coalesce(settings, '{}'::jsonb) || '{"visibility_mode":"${modo}"}'
       where id = '${GOV_ORG}';
      create temp table todas on commit drop as select c.* from public.conversations c;
      grant select on todas to authenticated;
      select set_config('request.jwt.claims', '{"sub":"${usuario}","role":"authenticated"}', true);
      set local role authenticated;
      select concat_ws('|',
        (select coalesce(string_agg(id::text, ',' order by id), '-') from public.conversations),
        (select coalesce(string_agg(t.id::text, ',' order by t.id), '-') from todas t
          where public.comando_da_conversa(row(t.*)::public.conversations) is not null),
        (select coalesce(string_agg(t.id::text, ',' order by t.id), '-') from todas t
          where public.automatico_da_conversa(row(t.*)::public.conversations) is not null));
      rollback;
    `).split("\nROLLBACK")[0]!,
  );
  const [pelaRls, comando, automatico] = out.split("|") as [string, string, string];
  return { pelaRls, comando, automatico };
}

describe.each(MODOS)("visibility_mode = %s", (modo) => {
  it.each(PAPEIS)("a função responde exatamente nas conversas que %s lê", (usuario) => {
    const { pelaRls, comando, automatico } = visto(usuario, modo);
    expect(comando).toBe(pelaRls);
    expect(automatico).toBe(pelaRls);
  });
});

it("o participante e o membro do setor seguem a mesma regra da tabela", () => {
  const preparo = `
    update public.conversations set assigned_to_user_id = '${GOV_AGENT_A}' where organization_id = '${GOV_ORG}';
    insert into public.conversation_participants (organization_id, conversation_id, user_id)
      values ('${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_AGENT_B}');`;
  for (const modo of ["own", "own_and_sector"]) {
    const { pelaRls, comando } = visto(GOV_AGENT_B, modo, preparo);
    expect(pelaRls).toContain(GOV_CONV_UNASSIGNED);
    expect(comando).toBe(pelaRls);
  }
  const setor = `update public.conversations set assigned_to_user_id = '${GOV_AGENT_A}', sector_id = '${SETOR}'
    where id = '${GOV_CONV_UNASSIGNED}';`;
  const { pelaRls, comando } = visto(GOV_AGENT_B, "own_and_sector", setor);
  expect(pelaRls).toContain(GOV_CONV_UNASSIGNED);
  expect(comando).toBe(pelaRls);
});

it("um contacto pessoal fecha o ramo do participante", () => {
  const preparo = `
    update public.conversations set assigned_to_user_id = '${GOV_AGENT_A}' where organization_id = '${GOV_ORG}';
    insert into public.conversation_participants (organization_id, conversation_id, user_id)
      values ('${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_AGENT_B}');
    update public.contacts set is_personal = true where id =
      (select contact_id from public.conversations where id = '${GOV_CONV_UNASSIGNED}');`;
  const { pelaRls, comando } = visto(GOV_AGENT_B, "own", preparo);
  expect(pelaRls).not.toContain(GOV_CONV_UNASSIGNED);
  expect(comando).toBe(pelaRls);
});

it("quem já saiu da conversa deixa de receber resposta", () => {
  const preparo = `
    update public.conversations set assigned_to_user_id = '${GOV_AGENT_A}' where organization_id = '${GOV_ORG}';
    insert into public.conversation_participants (organization_id, conversation_id, user_id, left_at)
      values ('${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_AGENT_B}', now());`;
  const { pelaRls, comando } = visto(GOV_AGENT_B, "own", preparo);
  expect(pelaRls).not.toContain(GOV_CONV_UNASSIGNED);
  expect(comando).toBe(pelaRls);
});

it("uma linha forjada com o contacto trocado não responde", () => {
  const out = sql(`
    begin;
    create temp table forjada on commit drop as select c.* from public.conversations c where c.id = '${GOV_CONV_UNASSIGNED}';
    update forjada set contact_id = gen_random_uuid();
    grant select on forjada to authenticated;
    select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","role":"authenticated"}', true);
    set local role authenticated;
    select 'R:' || coalesce(public.comando_da_conversa(row(f.*)::public.conversations), 'nulo') from forjada f;
    rollback;`);
  expect(out).toContain("R:nulo");
});

it("um contacto pessoal fecha o ramo do participante", () => {
  const preparo = `
    update public.conversations set assigned_to_user_id = '${GOV_AGENT_A}' where organization_id = '${GOV_ORG}';
    insert into public.conversation_participants (organization_id, conversation_id, user_id)
      values ('${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_AGENT_B}');
    update public.contacts set is_personal = true where id =
      (select contact_id from public.conversations where id = '${GOV_CONV_UNASSIGNED}');`;
  const { pelaRls, comando } = visto(GOV_AGENT_B, "own", preparo);
  expect(pelaRls).not.toContain(GOV_CONV_UNASSIGNED);
  expect(comando).toBe(pelaRls);
});

it("quem já saiu da conversa deixa de receber resposta", () => {
  const preparo = `
    update public.conversations set assigned_to_user_id = '${GOV_AGENT_A}' where organization_id = '${GOV_ORG}';
    insert into public.conversation_participants (organization_id, conversation_id, user_id, left_at)
      values ('${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_AGENT_B}', now());`;
  const { pelaRls, comando } = visto(GOV_AGENT_B, "own", preparo);
  expect(pelaRls).not.toContain(GOV_CONV_UNASSIGNED);
  expect(comando).toBe(pelaRls);
});

it("uma linha forjada com o contacto trocado não responde", () => {
  const out = sql(`
    begin;
    create temp table forjada on commit drop as select c.* from public.conversations c where c.id = '${GOV_CONV_UNASSIGNED}';
    update forjada set contact_id = gen_random_uuid();
    grant select on forjada to authenticated;
    select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","role":"authenticated"}', true);
    set local role authenticated;
    select 'R:' || coalesce(public.comando_da_conversa(row(f.*)::public.conversations), 'nulo') from forjada f;
    rollback;`);
  expect(out).toContain("R:nulo");
});

it("uma linha forjada com o id de uma conversa visível e a empresa trocada não responde", () => {
  const out = sql(`
    begin;
    create temp table forjada on commit drop as select c.* from public.conversations c where c.id = '${GOV_CONV_UNASSIGNED}';
    update forjada set organization_id = gen_random_uuid();
    grant select on forjada to authenticated;
    select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","role":"authenticated"}', true);
    set local role authenticated;
    select 'R:' || coalesce(public.comando_da_conversa(row(f.*)::public.conversations), 'nulo') from forjada f;
    rollback;`);
  expect(out).toContain("R:nulo");
});

it("o servidor e as funções que correm como donas continuam a receber resposta", () => {
  expect(lastLine(sql(`select public.comando_da_conversa(c) is not null from public.conversations c
    where c.id = '${GOV_CONV_UNASSIGNED}';`))).toBe("t");
});
