import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/** A turn still running, or a late webhook, writes after the person was erased. */
const O = "eb000000-0000-4000-8000-000000000001";
const P = "eb000000-0000-4000-8000-0000000000c1";
const CANAL = "eb000000-0000-4000-8000-0000000000d1";
const CV = "eb000000-0000-4000-8000-0000000000f1";
const um = (q: string) => sql(q).trim();

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name) values ('${O}','eb','EB','EB');
    insert into public.channel_sessions (id, organization_id, webhook_secret_encrypted, waha_session_name)
      values ('${CANAL}','${O}','x','eb');
    insert into public.contacts (id, organization_id, name, display_name) values ('${P}','${O}','Lia Paz','Lia Paz');
    insert into public.conversations (id, organization_id, contact_id, channel_session_id)
      values ('${CV}','${O}','${P}','${CANAL}');
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id)
      select 'eb000000-0000-4000-8000-000000000101', '${O}', pipeline_id, id, 'n', '${P}'
        from public.crm_stages where organization_id = '${O}' order by position limit 1;
    select public.fn_lgpd_cascade_redact_contact('${O}','${P}',null);
    insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, sent_via, body, media_storage_path, sent_at)
      values
        -- the provider delivers late what was sent before the erasure
        ('${O}','${CV}','${CANAL}','${P}','text','inbound','external_device','sou a Lia Paz','${O}/wa/tarde.ogg', now() - interval '1 minute'),
        -- the answer of the turn that was running
        ('${O}','${CV}','${CANAL}','${P}','text','outbound','ai','Ola Lia Paz', null, now() + interval '1 second'),
        -- the person writes again afterwards: that is new, and stays
        ('${O}','${CV}','${CANAL}','${P}','text','inbound','external_device','voltei', null, now() + interval '1 minute');
    insert into public.ai_agents (id, organization_id, name, system_prompt)
      values ('eb000000-0000-4000-8000-0000000000a1','${O}','a','p');
    insert into public.ai_agent_versions (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id)
      values ('eb000000-0000-4000-8000-0000000000a2','${O}','eb000000-0000-4000-8000-0000000000a1',1,'p','anthropic','m','${CANAL}');
    insert into public.ai_agent_runs (organization_id, agent_id, agent_version_id, conversation_id, contact_id, input_text, output_text, created_at)
      values ('${O}','eb000000-0000-4000-8000-0000000000a1','eb000000-0000-4000-8000-0000000000a2','${CV}','${P}','Lia Paz perguntou','Ola Lia Paz', now() - interval '1 minute');
    insert into public.crm_lead_activities (organization_id, lead_id, contact_id, type, source_module, actor_kind, evidence, reason, payload)
      values ('${O}','eb000000-0000-4000-8000-000000000101','${P}','note','crm','ai','{"llm_call_ids":["eb000000-0000-4000-8000-0000000000e1"]}','Lia Paz pediu','{"texto":"Lia Paz"}');
  `);
});

describe("LGPD: nothing about an erased person is written afterwards", () => {
  it("a late message loses its content and its file is queued", () => {
    expect(um(`select string_agg(body||'|'||(media_storage_path is null), ',' order by body) from public.messages where conversation_id='${CV}'`))
      .toBe("[mensagem anonimizada]|true,[mensagem anonimizada]|true,voltei|true");
    expect(um(`select count(*) from public.storage_redaction_queue where object_path='${O}/wa/tarde.ogg'`)).toBe("1");
  });

  it("a turn that was running keeps no text", () => {
    expect(um(`select count(*) from public.ai_agent_runs where contact_id='${P}' and input_text is null and output_text is null`))
      .toBe("1");
    sql(`update public.ai_agent_runs set output_text='Lia Paz outra vez' where contact_id='${P}';`);
    expect(um(`select coalesce(output_text,'-') from public.ai_agent_runs where contact_id='${P}'`)).toBe("-");
  });

  it("an activity keeps no free text", () => {
    expect(um(`select coalesce(reason,'-')||'|'||payload::text from public.crm_lead_activities where contact_id='${P}' and type='note'`))
      .toBe("-|{}");
  });
});
