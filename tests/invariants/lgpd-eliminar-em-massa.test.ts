import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { tratarFila } from "./lgpd-fila";

/**
 * Deleting records: merged ones, many at once, in any order, and with someone
 * writing at the same time. Everything here runs with the 8 s limit of the API.
 */
const O = "ec000000-0000-4000-8000-000000000001";
const VIZINHA = "ec000000-0000-4000-8000-000000000002";
const ADMIN = "ec000000-0000-4000-8000-0000000000a1";
const CANAL = "ec000000-0000-4000-8000-0000000000d1";
const id = (n: number) => `ec000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const um = (q: string) => sql(q).trim();
const como = (q: string) => `
  set statement_timeout = '8s';
  set role authenticated;
  set request.jwt.claims = '{"sub":"${ADMIN}","role":"authenticated"}';
  ${q}`;
const ultima = (s: string) => s.trim().split("\n").pop() ?? "";
const psql = (script: string) =>
  promisify(execFile)("docker", [
    "exec", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", "postgres",
    "-v", "ON_ERROR_STOP=1", "-tA", "-c", script,
  ]);
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
const negocio = (n: number, contato: number, titulo: string) => `
  insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id)
    select '${id(n)}', '${O}', pipeline_id, id, '${titulo}', '${id(contato)}'
      from public.crm_stages where organization_id = '${O}' order by position limit 1;`;
/** Two records of one person, both with a conversation on the same channel, merged by the product. */
const fundidas = (n: number) => `
  insert into public.contacts (id, organization_id, name, display_name, email) values
    ('${id(n)}','${O}','Principal ${n}','Principal ${n}','p${n}@invariant.test'),
    ('${id(n + 1)}','${O}','Absorvida ${n}','Absorvida ${n}','a${n}@invariant.test');
  insert into public.conversations (id, organization_id, contact_id, channel_session_id) values
    ('${id(n + 500)}','${O}','${id(n)}','${CANAL}'), ('${id(n + 501)}','${O}','${id(n + 1)}','${CANAL}');
  insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, sent_via, body, media_storage_path) values
    ('${O}','${id(n + 500)}','${CANAL}','${id(n)}','text','inbound','external_device','sou Principal ${n}', null),
    ('${O}','${id(n + 501)}','${CANAL}','${id(n + 1)}','text','inbound','external_device','sou Absorvida ${n}','${O}/wa/${n}.ogg');
  ${negocio(n + 700, n + 1, `Negocio da Absorvida ${n}`)}
  select public.fn_mesclar_contatos('${O}','${id(n)}', array['${id(n + 1)}']::uuid[]);`;
const vestigios = (n: number) =>
  um(`select (select count(*) from public.contacts where id in ('${id(n)}','${id(n + 1)}'))
      + (select count(*) from public.conversations where contact_id in ('${id(n)}','${id(n + 1)}'))
      + (select count(*) from public.crm_leads where organization_id='${O}' and title like '%Absorvida ${n}%')`);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${ADMIN}','a1-ec@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${O}','ec','EC','EC'), ('${VIZINHA}','ec2','EC2','EC2');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${ADMIN}','${O}','admin',now());
    insert into public.channel_sessions (id, organization_id, webhook_secret_encrypted, waha_session_name) values ('${CANAL}','${O}','x','ec');
  `);
});

describe("a record that absorbed another", () => {
  it("is deleted by the product, with the conversation both had on the same channel", () => {
    sql(fundidas(10));
    expect(ultima(sql(como(`select public.fn_apagar_contato_com_historico('${id(10)}','${O}');`)))).toBe("t");
    expect(vestigios(10)).toBe("0");
    // the file of the absorbed conversation is queued, and the work still knows it
    expect(um(`select count(*) from public.lgpd_ficheiros_do_apagamento where object_path='${O}/wa/10.ogg'`)).toBe("1");
    expect(um(`select count(*) from public.api_audit_log where action='contact.deleted' and resource_id='${id(10)}'`)).toBe("1");
  });

  it.each([["the principal first", 20, "asc"], ["the absorbed first", 30, "desc"]])(
    "is deleted together with it in one statement, %s", (_nome, n, ordem) => {
      sql(`${fundidas(n)}
        delete from public.messages where organization_id='${O}';
        delete from public.conversations where organization_id='${O}';
        -- a rewritten row goes to the end: the scan meets the other one first
        update public.contacts set display_name = display_name where id = '${id(ordem === "asc" ? n + 1 : n)}';`);
      sql(como(`delete from public.contacts where organization_id='${O}' and id in ('${id(n)}','${id(n + 1)}');`));
      expect(vestigios(n)).toBe("0");
    });

  it("follows a chain of merges", () => {
    sql(`insert into public.contacts (id, organization_id, name, display_name) values
        ('${id(40)}','${O}','Um','Um'), ('${id(41)}','${O}','Dois','Dois'), ('${id(42)}','${O}','Tres','Tres');
      update public.contacts set is_merged_into='${id(41)}', merged_at=now() where id='${id(42)}';
      update public.contacts set is_merged_into='${id(40)}', merged_at=now() where id='${id(41)}';
      delete from public.contacts where id='${id(40)}';`);
    expect(um(`select count(*) from public.contacts where id in ('${id(40)}','${id(41)}','${id(42)}')`)).toBe("0");
  });
});

describe("many records in one statement", () => {
  beforeAll(() => {
    sql(`
      insert into public.contacts (id, organization_id, name, display_name, phone_number, email)
        select ('ec100000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '${O}', 'Pessoa '||g, 'Pessoa '||g,
               '+3519'||lpad(g::text,8,'0'), 'pessoa'||g||'@invariant.test' from generate_series(1,2000) g;
      insert into public.crm_leads (organization_id, pipeline_id, stage_id, title, contact_id)
        select '${O}', s.pipeline_id, s.id, 'Negocio de Pessoa '||g, ('ec100000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid
          from generate_series(1,2000) g, lateral (select id, pipeline_id from public.crm_stages where organization_id='${O}' order by position limit 1) s;
      insert into public.orders (organization_id, external_provider, external_id, contact_id, status, total_cents, ordered_at, payload)
        select '${O}', 'nuvemshop', 'o'||g, ('ec100000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, 'paid', 10, now(),
               jsonb_build_object('nota','para Pessoa '||g, 'outra','Vizinho', 'total', 10) from generate_series(1,50) g;
      update public.contacts set is_merged_into='ec100000-0000-4000-8000-000000000001', merged_at=now()
        where id in ('ec100000-0000-4000-8000-000000000002','ec100000-0000-4000-8000-000000000003');
    `);
  });

  it("empties what each one had, within the limit of the API, and queues one piece of work", () => {
    sql(`delete from public.lgpd_apagamentos_pendentes;`);
    sql(como(`delete from public.contacts where organization_id='${O}' and name like 'Pessoa %';`));
    expect(um(`select count(*) from public.contacts where organization_id='${O}' and name like 'Pessoa %'`)).toBe("0");
    expect(um(`select count(*) from public.crm_leads where organization_id='${O}' and (title like '%Pessoa%' or contact_id is not null)`)).toBe("0");
    // each order loses the strings of ITS person; the rest of the document stays
    expect(um(`select distinct payload::text from public.orders where organization_id='${O}'`))
      .toBe('{"nota": null, "outra": "Vizinho", "total": 10}');
    expect(um(`select count(*) from public.lgpd_apagamentos_pendentes where organization_id='${O}'`)).toBe("1");
    expect(um(`select count(*) from public.api_audit_log where action='contact.deleted' and resource_id::text like 'ec100000-%'`)).toBe("2000");
  });

  it("the queue finishes it: what cites any of them loses its text, the rest does not", () => {
    sql(`insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload, status) values
      ('${O}','message.received','x', gen_random_uuid(), '{"contact":"ec100000-0000-4000-8000-000000001999","text":"ola"}','done'),
      ('${O}','message.received','x', gen_random_uuid(), '{"contact":"ec199999-0000-4000-8000-000000001999","text":"de outra"}','done'),
      ('${VIZINHA}','message.received','x', gen_random_uuid(), '{"contact":"ec100000-0000-4000-8000-000000001999","text":"vizinha"}','done');
      update public.event_log set status='done' where organization_id='${O}';`);
    tratarFila();
    expect(um(`select string_agg(coalesce(payload->>'text','-'), ',' order by payload->>'text' nulls first) from public.event_log
      where event_type='message.received' and entity_kind='x' and organization_id in ('${O}','${VIZINHA}')`)).toBe("-,de outra,vizinha");
    expect(um(`select count(*) from public.lgpd_apagamentos_pendentes where organization_id='${O}'`)).toBe("0");
  });

  it("one bad row holds only the people it is about", () => {
    sql(`insert into public.contacts (id, organization_id, name, display_name)
           select ('ec200000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '${O}', 'Lote '||g, 'Lote '||g from generate_series(1,4) g;
      delete from public.contacts where organization_id='${O}' and name like 'Lote %';
      insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload, status)
        select '${O}','message.received','lote', ('ec200000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, jsonb_build_object('text','lote '||g), 'done' from generate_series(1,4) g;
      create function public.zz_ec_recusa() returns trigger language plpgsql as $$ begin raise exception 'recusa'; end $$;
      create trigger zz_ec_recusa before update on public.event_log for each row
        when (old.entity_id = 'ec200000-0000-4000-8000-000000000003') execute function public.zz_ec_recusa();`);
    for (let i = 0; i < 30; i++) {
      sql("update public.lgpd_apagamentos_pendentes set next_attempt_at=now() where status='pendente';");
      tratarFila();
    }
    sql("drop trigger zz_ec_recusa on public.event_log; drop function public.zz_ec_recusa();");
    expect(um(`select string_agg(coalesce(payload->>'text','-'), ',' order by entity_id) from public.event_log where entity_kind='lote'`))
      .toBe("-,-,lote 3,-");
    expect(um(`select string_agg(status||':'||ids::text, ',') from public.lgpd_apagamentos_pendentes where organization_id='${O}'`))
      .toBe("falhado:{ec200000-0000-4000-8000-000000000003}");
    sql("delete from public.lgpd_apagamentos_pendentes;");
  }, 120_000);
});

describe("many conversations in one statement", () => {
  it("queue one piece of work and empty what only they linked", () => {
    sql(`delete from public.lgpd_apagamentos_pendentes;
      insert into public.contacts (id, organization_id, name, display_name) values ('${id(60)}','${O}','Com Conversas','Com Conversas');
      insert into public.ai_agents (id, organization_id, name, system_prompt) values ('${id(61)}','${O}','a','p');
      insert into public.ai_agent_versions (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id)
        values ('${id(62)}','${O}','${id(61)}',1,'p','anthropic','m','${CANAL}');
      insert into public.channel_sessions (id, organization_id, webhook_secret_encrypted, waha_session_name)
        select ('ec300000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '${O}', 'x', 'ec'||g from generate_series(1,20) g;
      insert into public.conversations (id, organization_id, contact_id, channel_session_id)
        select ('ec400000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '${O}', '${id(60)}', ('ec300000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid from generate_series(1,20) g;
      insert into public.ai_agent_runs (organization_id, agent_id, agent_version_id, conversation_id, input_text)
        select '${O}','${id(61)}','${id(62)}', ('ec400000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, 'perguntou '||g from generate_series(1,20) g;
      delete from public.conversations where contact_id='${id(60)}';`);
    expect(um(`select count(*) from public.ai_agent_runs where organization_id='${O}' and input_text like 'perguntou%'`)).toBe("0");
    expect(um(`select count(*)||'|'||max(cardinality(ids))||'|'||bool_and(titulares = array['${id(60)}']::uuid[]) from public.lgpd_apagamentos_pendentes where organization_id='${O}'`))
      .toBe("1|20|true");
  });
});

describe("someone writes about the person while the record is deleted", () => {
  it("the row that arrives in between is emptied too", async () => {
    sql(`insert into public.contacts (id, organization_id, name, display_name) values ('${id(70)}','${O}','A Meio','A Meio');`);
    const escreve = psql(`begin; insert into public.crm_tasks (organization_id, contact_id, title) values ('${O}','${id(70)}','Ligar a A Meio'); select pg_sleep(1.5); commit;`);
    await espera(400);
    const apaga = await psql(`select public.fn_apagar_contato_com_historico('${id(70)}','${O}');`);
    await escreve;
    expect(apaga.stdout.trim()).toBe("t");
    expect(um(`select title||'|'||(contact_id is null) from public.crm_tasks where organization_id='${O}'`)).toBe("Tarefa anonimizada|true");
  });
});

describe("the triggers that follow the links run before the foreign keys cut them", () => {
  it.each(["contacts", "conversations"])("%s", (tabela) => {
    expect(um(`select bool_and(a.tgname < r.tgname) from pg_trigger a, pg_trigger r
      where a.tgrelid = 'public.${tabela}'::regclass and r.tgrelid = a.tgrelid
        and a.tgname like 'A\\_lgpd\\_%' and r.tgname like 'RI\\_%'`)).toBe("t");
  });
});

describe("undoing an import from yesterday", () => {
  const lote = id(8000);
  const desfazer = (apagar: boolean) =>
    JSON.parse(um(`select public.fn_importacao_desfazer('${O}','${lote}','${ADMIN}',${apagar});`)) as Record<string, string[]>;

  it("removes exactly what the preview promised, people and companies included", () => {
    sql(`
      insert into public.import_batches (id, organization_id, kind, filename, status, created_by, created_at, completed_at)
        values ('${lote}','${O}','companies_people','ontem.csv','completed','${ADMIN}', now() - interval '1 day', now() - interval '1 day');
      insert into public.companies (id, organization_id, legal_name, email, created_by, created_at, updated_at)
        select ('ec500000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '${O}', 'Firma '||g, 'imp'||g||'@invariant.test', '${ADMIN}', now() - interval '1 day', now() - interval '1 day' from generate_series(1,5) g;
      insert into public.people (id, organization_id, full_name, created_by, created_at, updated_at)
        select ('ec600000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '${O}', 'Importada '||g, '${ADMIN}', now() - interval '1 day', now() - interval '1 day' from generate_series(1,5) g;
      insert into public.contacts (id, organization_id, name, display_name, email, person_id, company_id, source, source_metadata, created_at, updated_at)
        select ('ec700000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '${O}', 'Importada '||g, 'Importada '||g, 'imp'||g||'@invariant.test',
               ('ec600000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, ('ec500000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid,
               'import_csv', '{"import_batch_id":"${lote}"}', now() - interval '1 day', now() - interval '1 day' from generate_series(1,5) g;
      insert into public.import_rows (organization_id, batch_id, row_number, status, company_id, person_id, contact_id, raw_data)
        select '${O}', '${lote}', g, 'success', ('ec500000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, ('ec600000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid,
               ('ec700000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, jsonb_build_object('nome','Importada '||g) from generate_series(1,5) g;`);
    const previa = desfazer(false);
    expect([previa.contatos?.length, previa.pessoas?.length, previa.empresas?.length, previa.mantidos]).toEqual([5, 5, 5, []]);
    const feito = desfazer(true);
    expect([feito.contatos?.length, feito.pessoas?.length, feito.empresas?.length, feito.mantidos]).toEqual([5, 5, 5, []]);
    expect(um(`select count(*) from public.import_rows where batch_id='${lote}' and raw_data::text like '%Importada%'`)).toBe("0");
  });
});

describe("another package's trigger on the same deletion", () => {
  it.each(["A_a_primeiro", "zz_ultimo"])("%s, before or after: same result", (nome) => {
    const n = nome === "zz_ultimo" ? 90 : 80;
    sql(`${fundidas(n)}
      create table if not exists public.zz_ec_numeros (contact_id uuid, email text);
      create or replace function public.zz_ec_outro() returns trigger language plpgsql as $$ begin
        insert into public.zz_ec_numeros values (old.id, old.email); return old; end $$;
      create trigger "${nome}_antes" before delete on public.contacts for each row execute function public.zz_ec_outro();
      create trigger "${nome}_depois" after delete on public.contacts for each row execute function public.zz_ec_outro();`);
    expect(ultima(sql(como(`select public.fn_apagar_contato_com_historico('${id(n)}','${O}');`)))).toBe("t");
    expect(vestigios(n)).toBe("0");
    // both records reached the other trigger with their address still on them, in both phases
    expect(um(`select count(*) from public.zz_ec_numeros where email in ('p${n}@invariant.test','a${n}@invariant.test')`)).toBe("4");
    sql(`drop trigger "${nome}_antes" on public.contacts; drop trigger "${nome}_depois" on public.contacts;`);
  });
});

describe("the company itself is deleted with erasures still in the queue", () => {
  it("goes whole, and leaves no work behind", () => {
    const n = 95;
    sql(`${fundidas(n)} select public.fn_apagar_contato_com_historico('${id(n)}','${O}');`);
    const daEmpresa = `select (select count(*) from public.lgpd_apagamentos_pendentes where organization_id='${O}')
      + (select count(*) from public.lgpd_ficheiros_do_apagamento where organization_id='${O}')`;
    expect(Number(um(daEmpresa))).toBeGreaterThan(1);
    sql(`update public.organizations set status='suspended', suspended_at=now(), suspended_kind='administrativa' where id='${O}';
      select public.fn_excluir_organizacao('${O}','${ADMIN}','ec','company closed in a test');`);
    expect(um(`select count(*) from public.organizations where id='${O}'`)).toBe("0");
    expect(um(daEmpresa)).toBe("0");
  });
});
