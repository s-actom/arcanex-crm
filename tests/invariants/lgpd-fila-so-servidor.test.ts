import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/** The erasure work lists hold the person's identifiers, files and address: server only. */
const O = "ec000000-0000-4000-8000-000000000001";
const ADMIN = "ec000000-0000-4000-8000-0000000000a1";
const ITEM = "ec000000-0000-4000-8000-0000000000f1";
const PEDIDO = "ec000000-0000-4000-8000-0000000000f2";
const TABELAS = ["lgpd_apagamentos_pendentes", "lgpd_ficheiros_do_apagamento", "lgpd_avisos_por_enviar", "lgpd_arquivo_a_esvaziar", "lgpd_arquivo_passagem"];

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${ADMIN}','admin-ec@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name) values ('${O}','ec','EC','EC');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${ADMIN}','${O}','admin',now());
    insert into public.lgpd_apagamentos_pendentes (id, organization_id) values ('${ITEM}','${O}');
    insert into public.lgpd_ficheiros_do_apagamento (item_id, organization_id, bucket, object_path) values ('${ITEM}','${O}','b','p');
    insert into public.lgpd_requests (id, organization_id, request_type, source, status, due_at) values ('${PEDIDO}','${O}','redact','manual','processing', now());
    insert into public.lgpd_avisos_por_enviar (request_id, organization_id) values ('${PEDIDO}','${O}');
    insert into public.lgpd_arquivo_a_esvaziar (organization_id, telefone, so_sem_outra_ficha) values ('${O}','5511900000000', false);
    insert into public.lgpd_arquivo_passagem (organization_id) values ('${O}');
  `);
});

describe.each(TABELAS)("%s", (tabela) => {
  it.each(["anon", "authenticated"])("%s cannot read it, not even the company's admin", (papel) => {
    expect(() =>
      sql(`set role ${papel}; set request.jwt.claims = '{"sub":"${ADMIN}","role":"${papel}"}';
        select count(*) from public.${tabela};`),
    ).toThrow(/permission denied/);
  });

  it("has no policy: a grant given by mistake still shows nothing", () => {
    expect(sql(`begin; grant select on public.${tabela} to authenticated; set local role authenticated;
      select set_config('request.jwt.claims','{"sub":"${ADMIN}","role":"authenticated"}',true);
      select 'linhas='||count(*) from public.${tabela}; rollback;`)).toContain("linhas=0");
  });

  it("the server reads it", () => {
    expect(sql(`set role service_role; select count(*) from public.${tabela} where organization_id='${O}';`))
      .toContain("1");
  });
});
