import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * Erasing a person rewrites rows that carry conditional CHECK constraints. A
 * redaction that violates one of them aborts the whole erasure. The inventory
 * test drops the checks to seed generically, so it cannot see this.
 */
const ORG = "e7000000-0000-4000-8000-000000000001";
const PESSOA = "e7000000-0000-4000-8000-000000000002";
const NEGOCIO = "e7000000-0000-4000-8000-000000000003";

describe("LGPD: erasing keeps the database rules satisfied", () => {
  it("anonymises a person with AI records, a closed demand and an ad click", () => {
    const saida = sql(`
      begin;
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${ORG}','org-regras-lgpd','Org regras','Org regras');
      insert into public.contacts (id, organization_id, name, display_name)
        values ('${PESSOA}','${ORG}','Pessoa Regras','Pessoa Regras');
      insert into public.crm_pipelines (id, organization_id, name, slug)
        values ('e7000000-0000-4000-8000-000000000004','${ORG}','Funil','regras');
      insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
        values ('e7000000-0000-4000-8000-000000000005','${ORG}','e7000000-0000-4000-8000-000000000004','Entrada','entrada',1000);
      -- other parents are not needed; CHECK constraints stay active in replica mode
      set local session_replication_role = replica;
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title)
        values ('${NEGOCIO}','${ORG}','e7000000-0000-4000-8000-000000000004','e7000000-0000-4000-8000-000000000005','${PESSOA}','Negocio');
      insert into public.crm_lead_activities (organization_id, lead_id, contact_id, source_module, source_id, type, actor_kind, evidence, reason)
        values ('${ORG}','${NEGOCIO}','${PESSOA}','ai',gen_random_uuid(),'note_added','ai',
          '{"run_ids":["r1"],"quote":"Pessoa Regras disse"}','Pessoa Regras pediu');
      insert into public.crm_lead_scores (lead_id, organization_id, ai_probability, ai_probability_band, ai_probability_reason, ai_probability_evidence)
        values ('${NEGOCIO}','${ORG}',80,'quente','Pessoa Regras quer comprar',
          '{"factors":[{"ancora":"Pessoa Regras"}]}');
      insert into public.demandas (organization_id, contact_id, lead_id, origem, dono_kind, estado, desfecho, fechada_em, assunto)
        values ('${ORG}','${PESSOA}','${NEGOCIO}','inbound','ia','resolvida','resolvida',now(),'Assunto da Pessoa Regras');
      insert into public.golden_candidates (organization_id, lead_id, job_id, fonte, skill, motivo)
        values ('${ORG}','${NEGOCIO}',gen_random_uuid(),'skill_match_miss','x','Pessoa Regras');
      insert into public.google_ads_click_refs (organization_id, token, gclid, contact_id)
        values ('${ORG}','tok-regras','gclid-regras','${PESSOA}');
      set local session_replication_role = origin;
      update public.contacts set is_anonymized = true, anonymized_at = now(), name = 'Anonimo', display_name = 'Anonimo'
       where id = '${PESSOA}';
      set constraints all immediate;  -- the linked rows are redacted at commit
      select concat_ws('|',
        (select evidence::text from public.crm_lead_activities where organization_id='${ORG}' and actor_kind='ai'),
        (select count(*) from public.crm_lead_scores where organization_id='${ORG}' and ai_probability_reason is not null),
        (select desfecho from public.demandas where organization_id='${ORG}'),
        (select count(*) from public.google_ads_click_refs where organization_id='${ORG}'));
      rollback;
    `);
    expect(saida).toContain('{"run_ids": ["r1"]}|0|resolvida|0');
  });
});
