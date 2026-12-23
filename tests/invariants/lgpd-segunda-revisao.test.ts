import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { tratarFila } from "./lgpd-fila";

/** Who may erase, what a deletion records, and a queue that survives being cut. */
const O = "e9000000-0000-4000-8000-000000000001";
const AGENTE = "e9000000-0000-4000-8000-0000000000a1";
const COLEGA = "e9000000-0000-4000-8000-0000000000a2";
const ADMIN = "e9000000-0000-4000-8000-0000000000a3";
const id = (n: number) => `e9000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const um = (q: string) => sql(q).trim();
const como = (user: string, q: string) => `
  set role authenticated;
  set request.jwt.claims = '{"sub":"${user}","role":"authenticated"}';
  ${q}`;
const falha = (q: string): string => {
  try {
    sql(q);
    return "";
  } catch (e) {
    return String((e as { stderr?: string }).stderr ?? e).match(/ERROR: {2}(.*)/)?.[1] ?? "erro";
  }
};
const pessoa = (n: number, nome: string, extra = "") =>
  `insert into public.contacts (id, organization_id, name, display_name${extra ? ", email" : ""})
     values ('${id(n)}','${O}','${nome}','${nome}'${extra ? `, '${extra}'` : ""});`;
const aviso = (contato: number, titulo: string) =>
  `insert into public.agent_inbox_items (organization_id, kind, title, ref_kind, ref_id, status)
     values ('${O}','other','${titulo}','contact','${id(contato)}','open');`;
const titulos = (contato: number) =>
  um(`select string_agg(title, ',' order by title) from public.agent_inbox_items where ref_id='${id(contato)}'`);
/** The event consumers have run: the queue waits for events still pending. */
const consumidos = () => sql(`update public.event_log set status='done' where organization_id='${O}' and status in ('pending','processing');`);
const psql = (script: string) =>
  promisify(execFile)("docker", [
    "exec", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", "postgres",
    "-v", "ON_ERROR_STOP=1", "-tA", "-c", script,
  ]);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${AGENTE}','a1-e9@invariant.test'),
      ('${COLEGA}','a2-e9@invariant.test'), ('${ADMIN}','a3-e9@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name, settings)
      values ('${O}','e9','E9','E9',
        '{"visibility_mode":"own","crm":{"esconder_contatos_de_outros_vendedores":true}}');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at)
      values ('${AGENTE}','${O}','agent',now()), ('${COLEGA}','${O}','agent',now()),
             ('${ADMIN}','${O}','admin',now());
    ${pessoa(1, "Ficha Do Colega")}
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id, owner_user_id)
      select '${id(101)}', '${O}', p.id, s.id, 'Negocio do colega', '${id(1)}', '${COLEGA}'
        from public.crm_pipelines p join public.crm_stages s on s.pipeline_id = p.id
       where p.organization_id = '${O}' order by s.position limit 1;
    ${aviso(1, "Ficha Do Colega ligou")}
  `);
});

describe("A: only who may delete the record can erase it", () => {
  const nada = () => {
    expect(titulos(1)).toBe("Ficha Do Colega ligou");
    expect(um(`select title from public.crm_leads where id='${id(101)}'`)).toBe("Negocio do colega");
    expect(um(`select count(*) from public.contacts where id='${id(1)}'`)).toBe("1");
    expect(um(`select count(*) from public.lgpd_apagamentos_pendentes where organization_id='${O}'`)).toBe("0");
  };

  it("the agent does not see the record", () => {
    expect(um(como(AGENTE, `select count(*) from public.contacts where id='${id(1)}';`)).split("\n").pop()).toBe("0");
  });

  it("a direct call erases nothing and answers the same for a record that does not exist", () => {
    const escondida = falha(como(AGENTE, `select public.fn_lgpd_antes_de_apagar('${id(1)}','${O}');`));
    const inexistente = falha(como(AGENTE, `select public.fn_lgpd_antes_de_apagar('${id(999)}','${O}');`));
    expect(escondida).toBe("contact_delete_not_allowed");
    expect(inexistente).toBe(escondida);
    nada();
  });

  it("the delete function answers false for both, and erases nothing", () => {
    for (const alvo of [id(1), id(999)]) {
      expect(um(como(AGENTE, `select public.fn_apagar_contato_com_historico('${alvo}','${O}');`)).split("\n").pop())
        .toBe("f");
    }
    nada();
  });

  it("one audit entry per deletion, written with it, even with two requests at once", async () => {
    sql(`${pessoa(2, "Duas Vezes")} ${aviso(2, "Duas Vezes ligou")}`);
    const pedido = como(ADMIN, `begin;
      select public.fn_apagar_contato_com_historico('${id(2)}','${O}'); select pg_sleep(1.5); commit;`);
    const primeiro = psql(pedido);
    await new Promise((r) => setTimeout(r, 400));
    const [a, b] = await Promise.all([primeiro, psql(pedido)]);
    expect([a.stdout, b.stdout].map((s) => /^t$/m.test(s)).sort()).toEqual([false, true]);
    expect(um(`select count(*) from public.api_audit_log where resource_id='${id(2)}' and action='contact.deleted'`)).toBe("1");
    expect(um(`select actor_user_id||'|'||(metadata->>'actor_type') from public.api_audit_log where resource_id='${id(2)}'`))
      .toBe(`${ADMIN}|user`);
    expect(titulos(2)).toBe("Contato anonimizado.");
  });
});

describe("D: the admin button cleans the audit like a request does", () => {
  it("cleans it", () => {
    sql(`${pessoa(3, "Pelo Botao")}
      insert into public.api_audit_log (organization_id, action, resource_type, resource_id, metadata)
        values ('${O}','contact.updated','contact','${id(3)}','{"motivo":"Pelo Botao mudou"}');`);
    // What the button does: the server cascade, with the administrator still signed in.
    sql(`set request.jwt.claims = '{"sub":"${ADMIN}","role":"authenticated"}';
      select public.fn_lgpd_cascade_redact_contact('${O}','${id(3)}',null);`);
    tratarFila();
    expect(um(`select coalesce(metadata->>'motivo','-') from public.api_audit_log where resource_id='${id(3)}' and action='contact.updated'`)).toBe("-");
  });

  it("a request about an already anonymised record finds what is left and finishes it", () => {
    sql(`${aviso(3, "Pelo Botao voltou a aparecer")}
      select public.fn_lgpd_retomar_apagamento('${O}','${id(3)}');`);
    tratarFila();
    expect(titulos(3)).toBe("Contato anonimizado.");
  });
});

describe("E: a grouped notice loses only this person's entry", () => {
  it("keeps the other deal", () => {
    sql(`${pessoa(4, "Um Do Grupo")} ${pessoa(5, "Outro Do Grupo")}
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id)
        select v.id::uuid, '${O}', s.pipeline_id, s.id, v.t, v.c::uuid
          from (values ('${id(104)}','n4','${id(4)}'), ('${id(105)}','n5','${id(5)}')) v(id,t,c),
               lateral (select id, pipeline_id from public.crm_stages where organization_id='${O}' order by position limit 1) s;
      insert into public.agent_inbox_items (organization_id, kind, title, body, ref_kind, ref_id, negocios, status)
        values ('${O}','other','2 negocios parados','Veja no Radar','pipeline', gen_random_uuid(),
                '[{"id":"${id(104)}"},{"id":"${id(105)}"}]','open');`);
    sql(`select public.fn_lgpd_cascade_redact_contact('${O}','${id(4)}',null);`);
    tratarFila();
    expect(um(`select title||'|'||negocios::text from public.agent_inbox_items where organization_id='${O}' and title like '%parados'`))
      .toBe(`2 negocios parados|[{"id": "${id(105)}"}]`);
  });
});

describe("G: absorbed records never come back", () => {
  it.each([["delete", 6], ["anonymise", 8]])("%s of the principal", (modo, n) => {
    sql(`${pessoa(n, "Principal", `p${n}@exemplo.pt`)} ${pessoa(n + 1, "Absorvida", `q${n}@exemplo.pt`)}
      update public.contacts set is_merged_into='${id(n)}', merged_at=now() where id='${id(n + 1)}';`);
    if (modo === "delete") {
      expect(um(como(ADMIN, `select public.fn_apagar_contato_com_historico('${id(n)}','${O}');`)).split("\n").pop()).toBe("t");
    } else {
      sql(`select public.fn_lgpd_cascade_redact_contact('${O}','${id(n)}',null);`);
    }
    expect(um(`select count(*) from public.contacts where organization_id='${O}'
                and (email = 'q${n}@exemplo.pt' or name = 'Absorvida' or display_name = 'Absorvida')`)).toBe("0");
  });
});

describe("what an erasure must leave alone", () => {
  const eu = id(20), outra = id(21);
  beforeAll(() => {
    sql(`
      insert into public.contacts (id, organization_id, name, display_name, phone_number) values
        ('${eu}','${O}','Eu Mesma','Eu Mesma','+351916000001'),
        ('${outra}','${O}','Outra Pessoa','Outra Pessoa',null);
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id)
        select v.id::uuid, '${O}', s.pipeline_id, s.id, v.t, v.c::uuid
          from (values ('${id(120)}','Meu negocio','${eu}'), ('${id(121)}','Negocio da outra','${outra}')) v(id,t,c),
               lateral (select id, pipeline_id from public.crm_stages where organization_id='${O}' order by position limit 1) s;
      insert into public.crm_lead_links (organization_id, lead_id, target_kind, target_id, link_kind)
        values ('${O}','${id(121)}','contact','${eu}','related');
      insert into public.crm_lead_attachments (organization_id, lead_id, field_key, file_name, storage_path)
        values ('${O}','${id(120)}','f','contrato de Eu Mesma.pdf','${O}/leads/${id(120)}/f/meu.pdf');
      insert into public.voice_calls (id, organization_id, direction, peer_phone, status)
        values ('${id(122)}','${O}','inbound','+351916000002','ended');
      -- numbers two records hold: older data, from before the one-number-one-record guard
      set session_replication_role = replica;
      insert into public.voice_calls (id, organization_id, direction, peer_phone, status)
        values ('${id(123)}','${O}','inbound','+351916000001','ended');
      insert into public.contact_phones (organization_id, contact_id, phone_number, tipo) values
        ('${O}','${eu}','+351916000002','celular'), ('${O}','${outra}','+351916000001','celular');
      update public.contacts set phone_number = '+351916000002' where id = '${outra}';
      set session_replication_role = origin;
      insert into public.webhook_lead_captures (organization_id, source_name, outcome, contact_id, captured_name, captured_phone)
        values ('${O}','site','criado','${outra}','Outra Pessoa','+351916000001');
      insert into public.api_audit_log (organization_id, action, resource_type, resource_id, metadata)
        values ('${O}','contact.updated','contact','${eu}','{"motivo":"texto da equipa"}');
      select public.fn_apagar_contato_com_historico('${eu}','${O}') from (select set_config('request.jwt.claims','{"sub":"${ADMIN}"}',true)) x;
    `);
    consumidos();
    tratarFila();
  });

  it("removes and queues the attachment of the person's deal", () => {
    expect(um(`select count(*) from public.crm_lead_attachments where lead_id='${id(120)}'`)).toBe("0");
    expect(um(`select count(*) from public.storage_redaction_queue where object_path='${O}/leads/${id(120)}/f/meu.pdf'`)).toBe("1");
  });
  it("leaves a deal owned by another record", () => {
    expect(um(`select title from public.crm_leads where id='${id(121)}'`)).toBe("Negocio da outra");
  });
  it.each([["as its number", 122, "+351916000002"], ["as a second number", 123, "+351916000001"]])(
    "leaves a call on a number another record holds %s", (_como, n, numero) => {
    expect(um(`select peer_phone from public.voice_calls where id='${id(n)}'`)).toBe(numero);
  });
  it("leaves the capture of another record", () => {
    expect(um(`select captured_name from public.webhook_lead_captures where contact_id='${outra}'`)).toBe("Outra Pessoa");
  });
  it("a deletion does not rewrite the audit entries of the record", () => {
    expect(um(`select metadata->>'motivo' from public.api_audit_log where resource_id='${eu}' and action='contact.updated'`))
      .toBe("texto da equipa");
  });
  it("an export younger than seven days stays", () => {
    sql(`insert into public.lgpd_requests (id, organization_id, request_type, source, status, due_at, result)
      values ('${id(460)}','${O}','data_request','manual','completed', now(),
        jsonb_build_object('json_path','${O}/${id(460)}/data.json','gerado_em', now() - interval '6 days')),
        ('${id(461)}','${O}','data_request','manual','completed', now(),
        jsonb_build_object('json_path','${O}/${id(461)}/data.json','gerado_em', now() - interval '8 days'));
      select public.fn_lgpd_expirar_exportacoes();`);
    expect(um(`select count(*) from public.storage_redaction_queue where request_id='${id(461)}'`)).toBe("1");
    expect(um(`select count(*) from public.storage_redaction_queue where request_id='${id(460)}'`)).toBe("0");
  });
});

describe("C: a request is finished only when everything of it is", () => {
  const pedido = id(301);
  it("waits for the queue, goes to review when an item gives up, and can be resumed", () => {
    sql(`${pessoa(10, "Com Pedido")} ${aviso(10, "Com Pedido ligou")}
      select public.fn_lgpd_cascade_redact_contact('${O}','${id(10)}',null);
      insert into public.lgpd_requests (id, organization_id, request_type, source, contact_id, status, due_at, result)
        values ('${pedido}','${O}','redact','manual','${id(10)}','processing', now(), '{"aguarda_vinculos":true}');
      insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload, status)
        values ('${O}','message.received','contact','${id(10)}','{"text":"ola"}','done');
      create function public.zz_recusa() returns trigger language plpgsql as $$ begin raise exception 'recusa'; end $$;
      create trigger zz_recusa before update on public.event_log for each row execute function public.zz_recusa();`);
    const estado = () => um(`select status||'|'||coalesce(error_message,'-') from public.lgpd_requests where id='${pedido}'`);
    sql("select public.fn_lgpd_concluir_pedidos();");
    expect(estado()).toBe("processing|-");
    for (let i = 0; i < 6; i++) {
      sql("update public.lgpd_apagamentos_pendentes set next_attempt_at=now();");
      tratarFila();
    }
    expect(estado()).toBe("pending_review|apagamento_por_concluir");
    // The flag goes, or the worker would skip the request once it is approved again.
    expect(um(`select coalesce(result ? 'aguarda_vinculos', false) from public.lgpd_requests where id='${pedido}'`)).toBe("f");
    expect(um(`select count(*) from public.agent_inbox_items where severity='critical'
      and ref_id = (select id from public.lgpd_apagamentos_pendentes where contact_id='${id(10)}')`)).toBe("1");
    sql(`drop trigger zz_recusa on public.event_log; drop function public.zz_recusa();
      -- approved again, then the worker resumes and marks it as waiting once more
      update public.lgpd_requests set status='processing', error_message=null,
        result = coalesce(result,'{}') || '{"aguarda_vinculos":true}' where id='${pedido}';
      select public.fn_lgpd_retomar_apagamento('${O}','${id(10)}');`);
    consumidos();
    tratarFila();
    expect(estado()).toBe("completed|-");
  });
});

describe("B: the queue works by time and survives being cut", () => {
  const item = () => um(`select status||'|'||attempts from public.lgpd_apagamentos_pendentes where contact_id='${id(11)}'`);

  beforeAll(() => {
    consumidos();
    tratarFila();
    sql("delete from public.lgpd_apagamentos_pendentes;");
    sql(`${pessoa(11, "Muitos Eventos")}
      insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload, status)
        select '${O}','message.received','contact','${id(11)}','{"text":"ola"}','done' from generate_series(1,12000);
      select public.fn_lgpd_cascade_redact_contact('${O}','${id(11)}',null);`);
    consumidos();
  });

  it("a process killed five times in a row stops being retried and warns", async () => {
    sql(`create function public.zz_dorme() returns trigger language plpgsql as $$ begin perform pg_sleep(30); return new; end $$;
      create trigger zz_dorme before update on public.event_log for each row execute function public.zz_dorme();`);
    for (let i = 0; i < 5; i++) {
      sql("update public.lgpd_apagamentos_pendentes set next_attempt_at=now();");
      const alvo = um("select public.fn_lgpd_reclamar_apagamento();");
      expect(alvo).not.toBe("");
      const passo = psql(`select public.fn_lgpd_apagamento_passo('${alvo}')`).catch(() => "morto");
      await new Promise((r) => setTimeout(r, 700));
      sql(`select pg_terminate_backend(pid) from pg_stat_activity
            where query like '%apagamento_passo%' and pid <> pg_backend_pid();`);
      await passo;
    }
    sql("drop trigger zz_dorme on public.event_log; drop function public.zz_dorme();");
    sql("update public.lgpd_apagamentos_pendentes set next_attempt_at=now();");
    expect(um("select public.fn_lgpd_reclamar_apagamento();")).toBe("");
    expect(item()).toBe("falhado|5");
    expect(um(`select count(*) from public.agent_inbox_items where ref_id = (select id from public.lgpd_apagamentos_pendentes where contact_id='${id(11)}')`)).toBe("1");
  }, 60_000);

  it("a big item that advances spends no attempt", () => {
    sql(`select public.fn_lgpd_retomar_apagamento('${O}','${id(11)}');`);
    const alvo = um("select public.fn_lgpd_reclamar_apagamento();");
    expect(um(`select public.fn_lgpd_apagamento_passo('${alvo}', 0);`)).toBe("mais");
    expect(item()).toBe("pendente|0");
  });

  it("a stuck item does not hold the others", () => {
    sql(`update public.lgpd_apagamentos_pendentes set next_attempt_at = now() + interval '1 hour';
      ${pessoa(12, "Depois")} ${aviso(12, "Depois ligou")}
      select public.fn_lgpd_cascade_redact_contact('${O}','${id(12)}',null);`);
    consumidos();
    tratarFila();
    expect(um(`select count(*) from public.lgpd_apagamentos_pendentes where contact_id='${id(12)}'`)).toBe("0");
  });

  it("a cut by the time limit is recorded as an attempt and reaches the admin", () => {
    sql(`update public.agent_inbox_items set status='resolved' where ref_kind='lgpd_apagamento';
      update public.lgpd_apagamentos_pendentes set next_attempt_at=now();`);
    const alvo = um("select public.fn_lgpd_reclamar_apagamento();");
    sql(`select public.fn_lgpd_apagamento_cortado('${alvo}','canceling statement due to statement timeout');`);
    expect(item()).toBe("pendente|1");
    expect(um(`select count(*) from public.agent_inbox_items where ref_id='${alvo}' and status='open'`)).toBe("1");
    tratarFila();
  });

  it("a new request passes ahead of the old anonymised records", () => {
    sql(`insert into public.lgpd_apagamentos_pendentes (organization_id, contact_id, ids, antigo, next_attempt_at)
           values ('${O}', gen_random_uuid(), '{}', true, now() - interval '1 day');
      ${pessoa(13, "Nova")} select public.fn_lgpd_cascade_redact_contact('${O}','${id(13)}',null);`);
    const alvo = um("select public.fn_lgpd_reclamar_apagamento();");
    expect(um(`select contact_id from public.lgpd_apagamentos_pendentes where id = '${alvo}';`)).toBe(id(13));
  });
});

describe("F: export files have a deadline in every state", () => {
  it.each(["completed", "pending_review", "received", "failed"])("%s: queued after seven days", (status) => {
    const pedido = id(400 + status.length);
    sql(`insert into public.lgpd_requests (id, organization_id, request_type, source, status, due_at, result, created_at, updated_at)
      values ('${pedido}','${O}','data_request','manual','${status}', now(),
        jsonb_build_object('json_path','${O}/${pedido}/data.json','gerado_em', now() - interval '8 days'),
        now() - interval '8 days', now());
      select public.fn_lgpd_expirar_exportacoes();`);
    expect(um(`select count(*) from public.storage_redaction_queue where request_id='${pedido}'`)).toBe("1");
  });

  it("erasing the person finds files of a request that never recorded them", () => {
    sql(`${pessoa(14, "Com Ficheiros")}
      insert into public.lgpd_requests (id, organization_id, request_type, source, contact_id, status, due_at, attempts)
        values ('${id(450)}','${O}','data_request','manual','${id(14)}','received', now(), 1);
      select public.fn_lgpd_cascade_redact_contact('${O}','${id(14)}',null);`);
    expect(um(`select string_agg(object_path, ',' order by object_path) from public.storage_redaction_queue where request_id='${id(450)}'`))
      .toBe(`${O}/${id(450)}/data.json,${O}/${id(450)}/report.pdf`);
  });
});
