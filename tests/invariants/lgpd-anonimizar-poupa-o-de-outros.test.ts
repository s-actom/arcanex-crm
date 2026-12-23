/**
 * Erasing a person must not empty what belongs to somebody else: a deal of another contact that only names them as
 * related. There is no way back from it. The other side counts as much: what nobody else uses has to end up empty,
 * attachments included. The B2B person (`people`) of a record IS the data subject, a record being one of their phones
 * (0449): anonymising any record empties it, and leaves the other records alone.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { tratarFila } from "./lgpd-fila";

// The queue of 9815 goes over the same rows afterwards and would hide a mistake of the anonymisation itself.
describe.each([["right after the call", "eb", false], ["after the queue too", "ec", true]])("%s", (_quando, prefixo, comFila) => {
  const O = `${prefixo}000000-0000-4000-8000-000000000001`;
  const id = (n: number) => `${prefixo}000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const um = (q: string) => sql(q).trim();

  const contato = (n: number, pessoa: number | null = null, fundidoEm: number | null = null) => `
    insert into public.contacts (id, organization_id, name, display_name, person_id, is_merged_into, merged_at)
      values ('${id(n)}','${O}','Ficha ${n}','Ficha ${n}',${pessoa ? `'${id(pessoa)}'` : "null"},${fundidoEm ? `'${id(fundidoEm)}', now()` : "null, null"});`;
  const pessoa = (n: number) => `
    insert into public.people (id, organization_id, full_name, email, notes) values ('${id(n)}','${O}','Pessoa ${n}','p${n}@invariant.test','nota ${n}');
    insert into public.company_people (organization_id, company_id, person_id, job_title, notes) values ('${O}','${id(900)}','${id(n)}','Compras','vinculo ${n}');`;
  const linhaImportada = (n: number, ficha: number | null, p: number) => `
    insert into public.import_rows (id, organization_id, batch_id, row_number, status, contact_id, person_id, raw_data)
      values ('${id(n)}','${O}','${id(901)}',${n},'success',${ficha ? `'${id(ficha)}'` : "null"},'${id(p)}','{"nome":"linha ${n}"}');`;
  /** A deal with everything the erasure empties in it. */
  const negocio = (n: number, dono: number | null, ligados: number[]) => `
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, description, custom_fields, tags, contact_id)
      select '${id(n)}','${O}', pipeline_id, id, 'Negocio ${n}', 'descricao', '{"cor":"azul"}', '{vip}', ${dono ? `'${id(dono)}'` : "null"}
        from public.crm_stages where organization_id = '${O}' order by position limit 1;
    insert into public.crm_lead_activities (organization_id, lead_id, source_module, type, payload, metadata)
      values ('${O}','${id(n)}','crm','note','{"texto":"nota do ${n}"}','{}');
    insert into public.lead_field_proposals (organization_id, lead_id, campo, valor_proposto, trecho, expires_at)
      values ('${O}','${id(n)}','cor','"azul"','trecho ${n}', now() + interval '1 day');
    insert into public.crm_lead_attachments (organization_id, lead_id, field_key, file_name, storage_path)
      values ('${O}','${id(n)}','comprovante','x.pdf','${O}/leads/${id(n)}/comprovante/${id(n)}.pdf');
    ${ligados.map((c) => `insert into public.crm_lead_links (organization_id, lead_id, target_kind, target_id, link_kind)
      values ('${O}','${id(n)}','contact','${id(c)}','related');`).join("\n")}`;
  /** One word per thing the deal keeps. */
  const negocioTem = (n: number) =>
    um(`select concat_ws(' ', case when l.title = 'Negocio ${n}' then 'title' end, case when l.description is not null then 'description' end,
          case when l.custom_fields <> '{}' then 'fields' end, case when l.tags <> '{}' then 'tags' end,
          (select 'note' from public.crm_lead_activities a where a.lead_id = l.id and a.payload ? 'texto'),
          (select 'proposal' from public.lead_field_proposals p where p.lead_id = l.id and p.trecho = 'trecho ${n}'),
          (select 'file' from public.crm_lead_attachments f where f.lead_id = l.id))
          from public.crm_leads l where l.id = '${id(n)}'`);
  const TUDO = "title description fields tags note proposal file";
  const pessoaTem = (n: number) =>
    um(`select concat_ws(' ', case when p.full_name = 'Pessoa ${n}' then 'name' end, case when p.email is not null then 'email' end,
          case when p.notes is not null then 'notes' end, (select 'job' from public.company_people c where c.person_id = p.id and c.job_title is not null),
          (select 'link' from public.company_people c where c.person_id = p.id and c.notes is not null))
          from public.people p where p.id = '${id(n)}'`);
  const PESSOA_INTEIRA = "name email notes job link";
  const importada = (n: number) => um(`select raw_data <> '{}' from public.import_rows where id = '${id(n)}'`);
  const anonimizar = (n: number) => {
    sql(`select public.fn_lgpd_cascade_redact_contact('${O}','${id(n)}',null);
         update public.event_log set status='done' where organization_id='${O}' and status in ('pending','processing');`);
    if (comFila) tratarFila();
  };

  beforeAll(() => {
    sql(`
      insert into public.organizations (id, slug, legal_name, display_name) values ('${O}','poupa-${prefixo}','P','P');
      insert into auth.users (id, email) values ('${id(902)}','${prefixo}@invariant.test');
      insert into public.companies (id, organization_id, legal_name) values ('${id(900)}','${O}','Empresa');
      insert into public.import_batches (id, organization_id, kind, filename, status, created_by) values ('${id(901)}','${O}','companies_people','x.csv','completed','${id(902)}');
      ${[501, 502, 503, 504].map(pessoa).join("\n")}
      ${contato(1, 501)} ${contato(2, 501)} ${contato(3)} ${contato(4, 502)} ${contato(5, 503)} ${contato(6, 503, 5)}
      ${linhaImportada(601, 1, 501)} ${linhaImportada(602, 2, 501)} ${linhaImportada(603, 4, 502)} ${linhaImportada(604, null, 501)}
      -- anonymised by the previous version: it still points to the person
      ${contato(7, 504)} update public.contacts set is_anonymized = true, anonymized_at = now(), person_id = '${id(504)}' where id = '${id(7)}';
      update public.contacts set person_id = '${id(504)}' where id = '${id(7)}'; update public.people set full_name = 'Pessoa 504' where id = '${id(504)}';
      ${contato(8, 504)} ${linhaImportada(605, null, 504)}
      ${negocio(101, 2, [1])} ${negocio(102, null, [1])} ${negocio(103, null, [1, 3])} ${negocio(104, 1, [2])} ${negocio(105, null, [5, 6])}
    `);
    anonimizar(1);
  });

  describe("anonymising one person", () => {
    it("control: their own deal is emptied, even with somebody else named in it", () => {
      expect(negocioTem(104)).toBe("");
    });
    it("keeps the deal of another contact that only names them", () => {
      expect(negocioTem(101)).toBe(TUDO);
    });
    it("keeps the deal with no owner that names another live contact too", () => {
      expect(negocioTem(103)).toBe(TUDO);
    });
    it("empties the deal with no owner that names nobody else, attachment included", () => {
      expect(negocioTem(102)).toBe("");
      expect(um(`select status from public.storage_redaction_queue where object_path like '%${id(102)}.pdf'`)).toBe("pending");
    });
    it("empties the B2B person and all their import rows, even with another live record", () => {
      expect(pessoaTem(501)).toBe("");
      expect([601, 602, 604].map(importada)).toEqual(["f", "f", "f"]);
    });
    it("and leaves the other record as it was", () => {
      expect(um(`select name || ' ' || is_anonymized || ' ' || (person_id = '${id(501)}') from public.contacts where id = '${id(2)}'`)).toBe("Ficha 2 false true");
    });
  });

  describe("what nobody else uses ends up empty", () => {
    it("the B2B person of a single record, with its import row", () => {
      anonimizar(4);
      expect(pessoaTem(502)).toBe("");
      expect(importada(603)).toBe("f");
    });
    it("a record anonymised before does not keep it", () => {
      expect([pessoaTem(504), importada(605)]).toEqual(["name", "t"]);
      anonimizar(8);
      expect([pessoaTem(504), importada(605)]).toEqual(["", "f"]);
    });
    it("records already merged count as the same person", () => {
      anonimizar(5);
      expect(pessoaTem(503)).toBe("");
      expect(negocioTem(105)).toBe("");
    });
    it("the last one to leave empties what was shared", () => {
      anonimizar(2);
      expect(negocioTem(101)).toBe("");
      expect(negocioTem(103)).toBe(TUDO);
      anonimizar(3);
      expect(negocioTem(103)).toBe("");
    });
  });

  describe.runIf(comFila)("deleting the record", () => {
    const eliminar = (n: number) => {
      sql(`select public.fn_apagar_contato_com_historico('${id(n)}','${O}');
        update public.event_log set status='done' where organization_id='${O}' and status in ('pending','processing');`);
      tratarFila();
    };
    beforeAll(() => {
      sql(`${[511].map(pessoa).join("\n")} ${contato(11, 511)} ${contato(12, 511)} ${linhaImportada(611, null, 511)}
        ${negocio(111, 12, [11])} ${negocio(112, null, [11])} ${negocio(113, null, [11, 12])}`);
      eliminar(11);
    });
    it("spares what the other record owns or is named in", () => {
      expect([negocioTem(111), negocioTem(113), pessoaTem(511), importada(611)]).toEqual([TUDO, TUDO, PESSOA_INTEIRA, "t"]);
    });
    it("empties what nobody else is named in, attachment included", () => {
      expect(negocioTem(112)).toBe("");
    });
    it("the last record takes the person, with the import row that only names the person", () => {
      eliminar(12);
      expect([pessoaTem(511), importada(611)]).toEqual(["", "f"]);
    });
  });
});
