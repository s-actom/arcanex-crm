import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * Erasing one person touches only what is linked to that person BY IDENTIFIER.
 * Two clients with similar names, two companies and an `agent` session.
 */
const O1 = "e8000000-0000-4000-8000-000000000001";
const O2 = "e8000000-0000-4000-8000-000000000002";
const AGENTE = "e8000000-0000-4000-8000-0000000000a1";
const DONO = "e8000000-0000-4000-8000-0000000000a2";
const MARIA = "e8000000-0000-4000-8000-0000000000c1";
const ANA = "e8000000-0000-4000-8000-0000000000c2";
const CANAL = "e8000000-0000-4000-8000-0000000000d1";
const PEDIDO = "e8000000-0000-4000-8000-0000000000e1";

const tratar = () => sql("select public.fn_lgpd_tratar_apagamentos(100)::text;");
const um = (q: string) => sql(q).trim();

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${AGENTE}','agente-e8@invariant.test'), ('${DONO}','dono-e8@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${O1}','e8-o1','O1','O1'), ('${O2}','e8-o2','O2','O2');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at)
      values ('${AGENTE}','${O1}','agent',now()), ('${DONO}','${O1}','admin',now());
    insert into public.contacts (id, organization_id, name, display_name, email, phone_number) values
      ('${MARIA}','${O1}','Maria Silva','Maria Silva','ana@exemplo.pt','+351912345678'),
      ('${ANA}','${O1}','Ana Maria Silva Costa','Ana Maria Silva Costa','mariana@exemplo.pt','+351913333333');
    insert into public.agent_inbox_items (organization_id, kind, title, body, ref_kind, ref_id, status) values
      ('${O1}','other','Ana Maria Silva Costa quer reembolso','ana@exemplo.pt e mariana@exemplo.pt','contact','${ANA}','open'),
      ('${O1}','other','Aviso da Maria','Maria Silva pediu','contact','${MARIA}','open');
    insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload, status) values
      ('${O1}','message.received','contact','${ANA}','{"contact_id":"${ANA}","text":"Sou a Ana Maria Silva Costa"}','done'),
      ('${O1}','message.received','contact','${MARIA}','{"contact_id":"${MARIA}","text":"Maria feita"}','done'),
      ('${O1}','test.pending_work','contact','${MARIA}','{"contact_id":"${MARIA}","text":"Maria pendente"}','pending');
    insert into public.api_audit_log (organization_id, action, resource_type, resource_id, metadata) values
      ('${O1}','contact.updated','contact','${ANA}','{"email":"mariana@exemplo.pt","motivo":"Ana Maria Silva Costa"}'),
      ('${O1}','contact.updated','contact','${MARIA}','{"motivo":"Maria Silva mudou de morada"}'),
      ('${O1}','lgpd.manually_approved','lgpd_request','${PEDIDO}','{"approved_reason":"desvio de 900 euros","note":"Maria Silva"}');
  `);
});

describe("LGPD: only the person asked for is erased", () => {
  it("an agent creating and deleting a record never touches the audit trail", () => {
    const antes = um(`select string_agg(metadata::text, ';' order by metadata::text) from public.api_audit_log where organization_id='${O1}'`);
    sql(`
      begin;
      set local role authenticated;
      select set_config('request.jwt.claims','{"sub":"${AGENTE}","role":"authenticated"}',true);
      insert into public.contacts (id, organization_id, name, display_name)
        values ('e8000000-0000-4000-8000-0000000000c9','${O1}','900 euros','900 euros');
      delete from public.contacts where id='e8000000-0000-4000-8000-0000000000c9';
      commit;
    `);
    tratar();
    expect(um(`select string_agg(metadata::text, ';' order by metadata::text) from public.api_audit_log where organization_id='${O1}'`)).toBe(antes);
  });

  it("anonymising Maria Silva leaves Ana Maria Silva Costa whole", () => {
    sql(`select public.fn_lgpd_cascade_redact_contact('${O1}','${MARIA}',null);`);
    tratar();
    expect(um(`select title||'|'||body from public.agent_inbox_items where ref_id='${ANA}'`))
      .toBe("Ana Maria Silva Costa quer reembolso|ana@exemplo.pt e mariana@exemplo.pt");
    expect(um(`select payload->>'text' from public.event_log where entity_id='${ANA}'`)).toBe("Sou a Ana Maria Silva Costa");
    expect(um(`select metadata->>'email' from public.api_audit_log where resource_id='${ANA}'`)).toBe("mariana@exemplo.pt");
  });

  it("the person's notice is replaced whole, processed events are cleaned, pending ones wait", () => {
    expect(um(`select coalesce(body,'-') from public.agent_inbox_items where ref_id='${MARIA}'`)).toBe("-");
    expect(um(`select string_agg(status||':'||coalesce(payload->>'text','-'), ',' order by status) from public.event_log where entity_id='${MARIA}' and event_type in ('message.received','test.pending_work')`))
      .toBe("done:-,pending:Maria pendente");
    sql(`update public.event_log set status='done' where organization_id='${O1}' and status='pending';
         update public.lgpd_apagamentos_pendentes set next_attempt_at=now();`);
    tratar();
    expect(um(`select count(*) from public.event_log where entity_id='${MARIA}' and payload->>'text' is not null`)).toBe("0");
    expect(um(`select count(*) from public.lgpd_apagamentos_pendentes where organization_id='${O1}'`)).toBe("0");
  });

  it("the audit keeps the row and action; only the person's own entries lose personal data", () => {
    expect(um(`select action||'|'||(metadata->>'motivo' is null) from public.api_audit_log where resource_id='${MARIA}' and action='contact.updated'`))
      .toBe("contact.updated|true");
    expect(um(`select metadata->>'approved_reason' from public.api_audit_log where resource_id='${PEDIDO}'`)).toBe("desvio de 900 euros");
  });

  it("a failing clean-up is recorded and retried, then raised in the inbox", () => {
    sql(`
      insert into public.lgpd_apagamentos_pendentes (organization_id, contact_id, ids)
        values ('${O1}', gen_random_uuid(), array['${ANA}'::uuid]);
      create function public.zz_recusa() returns trigger language plpgsql as $$ begin raise exception 'recusa do teste'; end $$;
      create trigger zz_recusa before update on public.agent_inbox_items for each row execute function public.zz_recusa();
    `);
    for (let i = 0; i < 5; i++) {
      sql("update public.lgpd_apagamentos_pendentes set next_attempt_at=now();");
      tratar();
    }
    sql("drop trigger zz_recusa on public.agent_inbox_items; drop function public.zz_recusa();");
    expect(um(`select status||'|'||attempts||'|'||last_error from public.lgpd_apagamentos_pendentes where organization_id='${O1}'`))
      .toBe("falhado|5|recusa do teste");
    expect(um(`select count(*) from public.agent_inbox_items where organization_id='${O1}' and severity='critical'`)).toBe("1");
    sql("delete from public.lgpd_apagamentos_pendentes;");
  });
});

describe("LGPD: deleting a company with a notice citing two records", () => {
  it("still deletes it", () => {
    sql(`
      insert into public.contacts (id, organization_id, name, display_name) values
        ('e8000000-0000-4000-8000-0000000000c5','${O2}','Rui Dias','Rui Dias'),
        ('e8000000-0000-4000-8000-0000000000c6','${O2}','Rui Dias Lopes','Rui Dias Lopes');
      insert into public.agent_inbox_items (organization_id, kind, title, body, ref_kind, ref_id, status)
        values ('${O2}','other','Aviso','Rui Dias e Rui Dias Lopes: e8000000-0000-4000-8000-0000000000c6','contact','e8000000-0000-4000-8000-0000000000c5','open');
      update public.organizations set status='suspended', suspended_at=now(), suspended_kind='administrativa' where id='${O2}';
      select public.fn_excluir_organizacao('${O2}','${DONO}','e8-o2','motivo de teste longo');
    `);
    expect(um(`select count(*) from public.organizations where id='${O2}'`)).toBe("0");
  });
});

describe("LGPD: deleting a record reaches what only the delete path sees", () => {
  const P = "e8000000-0000-4000-8000-0000000000f1";
  const V = "e8000000-0000-4000-8000-0000000000f2";
  const CV = "e8000000-0000-4000-8000-0000000000f3";
  const CVV = "e8000000-0000-4000-8000-0000000000f4";
  const hash = (t: string) => `encode(sha256(convert_to('${t}','UTF8')),'hex')`;

  beforeAll(() => {
    sql(`
      insert into public.channel_sessions (id, organization_id, webhook_secret_encrypted, waha_session_name)
        values ('${CANAL}','${O1}','x','e8');
      insert into public.contacts (id, organization_id, name, display_name, phone_number) values
        ('${P}','${O1}','Paulo Reis','Paulo Reis','+351914444444'),
        ('${V}','${O1}','Vera Reis','Vera Reis','+351915555555');
      insert into public.conversations (id, organization_id, contact_id, channel_session_id) values
        ('${CV}','${O1}','${P}','${CANAL}'), ('${CVV}','${O1}','${V}','${CANAL}');
      insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, body) values
        ('${O1}','${CV}','${CANAL}','${P}','text','outbound','ola paulo reis'),
        ('${O1}','${CVV}','${CANAL}','${V}','text','outbound','ola vera');
      insert into public.outbound_copies (organization_id, channel_session_id, normalized_text, normalized_hash) values
        ('${O1}','${CANAL}','ola paulo reis',${hash("ola paulo reis")}),
        ('${O1}','${CANAL}','ola vera',${hash("ola vera")});
      -- the run needs no real agent: its parents are not what is under test
      alter table public.ai_agent_runs drop constraint ai_agent_runs_agent_id_fkey,
        drop constraint ai_agent_runs_agent_version_id_fkey;
      set session_replication_role = replica;
      insert into public.ai_agent_runs (organization_id, agent_id, agent_version_id, conversation_id, status, input_text) values
        ('${O1}',gen_random_uuid(),gen_random_uuid(),'${CV}','completed','Paulo Reis escreveu');
      insert into public.channel_comments (organization_id, channel_session_id, provider, platform, external_id, post_id, author_id, author_name, text, contact_id)
        values ('${O1}','${CANAL}','meta','instagram','ext-e8','post','autor-paulo','Paulo Reis','comentario do Paulo','${P}');
      insert into public.webhook_lead_captures (organization_id, source_name, outcome, contact_id, remote_ip)
        values ('${O1}','site','criado','${P}','192.0.2.77');
      set session_replication_role = origin;
      select public.fn_apagar_contato_com_historico('${P}','${O1}');
    `);
    try {
      tratar();
    } catch {
      // the worker is only needed for citations; the assertions below are about the delete itself
    }
  });

  it("empties an AI run linked only through the conversation", () => {
    expect(um(`select count(*) from public.ai_agent_runs where organization_id='${O1}' and input_text is not null`)).toBe("0");
  });
  it("redacts the public comment", () => {
    expect(um(`select author_id||'|'||coalesce(author_name,'-')||'|'||text from public.channel_comments where organization_id='${O1}'`))
      .toBe("removido|-|[comentário anonimizado]");
  });
  it("drops the IP of the lead capture", () => {
    expect(um(`select coalesce(host(remote_ip),'-') from public.webhook_lead_captures where organization_id='${O1}'`)).toBe("-");
  });
  it("removes the sent copy of the person's message and keeps the other client's", () => {
    expect(um(`select string_agg(normalized_text, ',') from public.outbound_copies where organization_id='${O1}'`)).toBe("ola vera");
  });
});

describe("LGPD: the cascade keeps its own proof", () => {
  const P = "e8000000-0000-4000-8000-0000000000b1";
  const N = "e8000000-0000-4000-8000-0000000000b2";
  const F = "e8000000-0000-4000-8000-0000000000b3";
  const E = "e8000000-0000-4000-8000-0000000000b4";
  const R = "e8000000-0000-4000-8000-0000000000b5";
  let contagens = "";

  beforeAll(() => {
    sql(`
      insert into public.crm_pipelines (id, organization_id, name, slug) values ('${F}','${O1}','F','e8f');
      insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values ('${E}','${O1}','${F}','E','e8e',1000);
      insert into public.contacts (id, organization_id, name, display_name) values ('${P}','${O1}','Lia Sol','Lia Sol');
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title) values ('${N}','${O1}','${F}','${E}','${P}','N');
      insert into public.lgpd_requests (id, organization_id, request_type, source, due_at, contact_id, status, result)
        values ('${R}','${O1}','data_request','manual',now(),'${P}','completed',
          '{"pdf_path":"${O1}/${R}/report.pdf","json_path":"${O1}/${R}/data.json"}');
      set session_replication_role = replica;
      insert into public.lead_field_proposals (organization_id, lead_id, campo, valor_proposto, trecho, status, expires_at)
        values ('${O1}','${N}','cidade','"Faro"','Lia mora em Faro','pending',now()+interval '1 day');
      insert into public.crm_proposals (organization_id, lead_id, contact_id, titulo, pdf_path)
        values ('${O1}','${N}','${P}','Proposta Lia','${O1}/proposta-lia.pdf');
      set session_replication_role = origin;
    `);
    contagens = sql(`select public.fn_lgpd_cascade_redact_contact('${O1}','${P}','${R}')->'counts'->>'lead_field_proposals';`).trim();
  });

  it("counts the field proposals it redacted", () => expect(contagens).toBe("1"));
  it("queues the proposal PDF under the request", () => {
    expect(um(`select request_id::text from public.storage_redaction_queue where object_path='${O1}/proposta-lia.pdf'`)).toBe(R);
  });
  it("queues the person's exports for deletion", () => {
    expect(um(`select count(*) from public.storage_redaction_queue where bucket='lgpd-exports' and object_path like '${O1}/${R}/%'`)).toBe("2");
  });
});

describe("LGPD: records anonymised before this change are a batched task", () => {
  it("is queued without doing the work, and the worker finishes it", () => {
    const P = "e8000000-0000-4000-8000-0000000000b9";
    sql(`
      set session_replication_role = replica;
      insert into public.contacts (id, organization_id, name, display_name, is_anonymized, anonymized_at)
        values ('${P}','${O1}','Contato anonimizado','Contato anonimizado',true,now());
      insert into public.agent_inbox_items (organization_id, kind, title, body, ref_kind, ref_id, status)
        values ('${O1}','other','antigo','texto antigo','contact','${P}','open');
      set session_replication_role = origin;
      select public.fn_lgpd_enfileirar_anonimizados_antigos();
      select public.fn_lgpd_enfileirar_anonimizados_antigos();
    `);
    expect(um(`select count(*) from public.lgpd_apagamentos_pendentes where contact_id='${P}'`)).toBe("1");
    expect(um(`select body from public.agent_inbox_items where ref_id='${P}'`)).toBe("texto antigo");
    tratar();
    expect(um(`select coalesce(body,'-') from public.agent_inbox_items where ref_id='${P}'`)).toBe("-");
    sql("select public.fn_lgpd_enfileirar_anonimizados_antigos();");
    expect(um(`select count(*) from public.lgpd_apagamentos_pendentes where contact_id='${P}'`)).toBe("0");
  });
});

describe("LGPD: the pre-delete helper gives no power a role does not have", () => {
  const ALVO = "e8000000-0000-4000-8000-0000000000e7";
  const LEITOR = "e8000000-0000-4000-8000-0000000000e8";

  it("a viewer calling it directly redacts nothing", () => {
    sql(`
      insert into auth.users (id, email) values ('${LEITOR}','leitor@invariant.test');
      insert into public.user_organizations (user_id, organization_id, role, accepted_at)
        values ('${LEITOR}','${O1}','viewer', now());
      insert into public.contacts (id, organization_id, name, display_name)
        values ('${ALVO}','${O1}','Nuno Sa','Nuno Sa');
      insert into public.agent_inbox_items (organization_id, kind, title, ref_kind, ref_id, status)
        values ('${O1}','other','Nuno Sa pede contacto','contact','${ALVO}','open');
    `);
    sql(`
      set role authenticated;
      set request.jwt.claims = '{"sub":"${LEITOR}","role":"authenticated"}';
      select public.fn_lgpd_antes_de_apagar('${ALVO}','${O1}');
    `);
    expect(um(`select title from public.agent_inbox_items where ref_id='${ALVO}'`)).toBe("Nuno Sa pede contacto");
  });
});
