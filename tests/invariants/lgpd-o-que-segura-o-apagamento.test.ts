import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { tratarFila } from "./lgpd-fila";

/**
 * What the fourth review of the erasure found small, or found working with no test that fails without it.
 */
const O = "e4000000-0000-4000-8000-000000000001";
const EQUIPA = "e4000000-0000-4000-8000-0000000000a1";
const CANAL = "e4000000-0000-4000-8000-0000000000d1";
const id = (n: number) => `e4000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const um = (q: string) => sql(q).trim();
const psql = (script: string) =>
  promisify(execFile)("docker", [
    "exec", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-c", script,
  ]);
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pessoa = (n: number, nome: string) => `
  insert into public.contacts (id, organization_id, name, display_name) values ('${id(n)}','${O}','${nome}','${nome}');
  insert into public.conversations (id, organization_id, contact_id, channel_session_id) values ('${id(n + 500)}','${O}','${id(n)}','${CANAL}');`;
const enviada = (n: number, texto: string) => `
  insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, sent_via, body)
    values ('${O}','${id(n + 500)}','${CANAL}','${id(n)}','text','outbound','ai','${texto}');`;
const audio = (n: number) => `
  insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, sent_via, body, media_storage_path)
    values ('${O}','${id(n + 500)}','${CANAL}','${id(n)}','text','inbound','external_device','ouve','${O}/wa/${n}.ogg');`;
const evento = (alvo: number, texto: string, estado = "done") => `
  insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload, status)
    values ('${O}','message.received','contact','${id(alvo)}','{"text":"${texto}"}','${estado}');`;
const anonimizar = (n: number) => `select public.fn_lgpd_cascade_redact_contact('${O}','${id(n)}',null);`;
const eliminar = (...n: number[]) => n.length === 1
  ? `select public.fn_apagar_contato_com_historico('${id(n[0]!)}','${O}');`
  : `delete from public.messages where contact_id in (${n.map((x) => `'${id(x)}'`)});
     delete from public.conversations where contact_id in (${n.map((x) => `'${id(x)}'`)});
     delete from public.contacts where id in (${n.map((x) => `'${id(x)}'`)});`;
const pedido = (n: number, ficha: number) => `
  insert into public.lgpd_requests (id, organization_id, request_type, source, status, due_at, result)
    values ('${id(n)}','${O}','redact','manual','processing', now(), '{"aguarda_vinculos":true,"contact_id":"${id(ficha)}"}');`;
const estado = (n: number) => um(`select status||'|'||coalesce(error_message,'-') from public.lgpd_requests where id='${id(n)}'`);
const consumidos = () => sql(`update public.event_log set status='done' where organization_id='${O}' and status in ('pending','processing');`);
const jaPassou = () => sql("update public.lgpd_apagamentos_pendentes set next_attempt_at = now() where status='pendente';");
/** One claim, and its steps until something other than "more". */
const passar = () => {
  jaPassou();
  const item = um("select public.fn_lgpd_reclamar_apagamento();");
  let r: string;
  do r = um(`select public.fn_lgpd_apagamento_passo('${item}');`); while (r === "mais");
  return r;
};

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${EQUIPA}','a1-e4@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name) values ('${O}','e4','E4','E4');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${EQUIPA}','${O}','admin',now());
    insert into public.channel_sessions (id, organization_id, webhook_secret_encrypted, waha_session_name) values ('${CANAL}','${O}','x','e4');
  `);
});
beforeEach(() => {
  sql("delete from public.lgpd_apagamentos_pendentes; delete from public.storage_redaction_queue; delete from public.outbound_copies;");
});

describe("the copies of what was sent", () => {
  const copia = (texto: string) => `
    insert into public.outbound_copies (organization_id, channel_session_id, normalized_text, normalized_hash)
      values ('${O}','${CANAL}','${texto}', public.fn_lgpd_resumo_da_copia('${texto}'));`;
  // The copy keeps the text without capitals and with single spaces: two messages that differ only in that share it.
  it.each([["deleting", 10, eliminar], ["anonymising", 20, anonimizar]] as const)(
    "%s a person keeps the copy somebody else was also sent, with other capitals and spaces",
    (_nome, n, apagar) => {
      sql(`${pessoa(n, "Um")} ${pessoa(n + 1, "Outro")}
        ${enviada(n, `Ola,  Pedido ${n}`)} ${enviada(n + 1, `ola, PEDIDO ${n}`)} ${enviada(n, `so deste ${n}`)}
        ${copia(`ola, pedido ${n}`)} ${copia(`so deste ${n}`)}
        ${apagar(n)}`);
      expect(um(`select string_agg(normalized_text, ',') from public.outbound_copies where organization_id='${O}'`)).toBe(`ola, pedido ${n}`);
      sql(apagar(n + 1));
      expect(um(`select count(*) from public.outbound_copies where organization_id='${O}'`)).toBe("0");
    },
  );
});

describe("several deletions in one item", () => {
  it("the last one is the one whose open writes are waited for", async () => {
    sql(`${[30, 31, 32, 33].map((n) => pessoa(n, `Massa ${n}`)).join("")} ${eliminar(30, 31)}
      update public.lgpd_apagamentos_pendentes set created_at = now() - interval '2 hours', juntado_em = now() - interval '2 hours';`);
    const aberta = psql(`begin; ${evento(32, "aberta")} select pg_sleep(5); commit;`);
    await espera(800);
    sql(eliminar(32, 33));
    consumidos();
    expect(um("select count(*) from public.lgpd_apagamentos_pendentes")).toBe("1");
    expect(passar()).toBe("adiado");
    await aberta;
    expect(passar()).not.toBe("falhou");
    expect(um(`select count(*) from public.event_log where organization_id='${O}' and payload->>'text' = 'aberta'`)).toBe("0");
  });

  it("holds the request of every person in it", () => {
    sql(`${[34, 35, 36, 37].map((n) => pessoa(n, `Titular ${n}`)).join("")} ${pedido(236, 36)}
      ${eliminar(34, 35)} ${eliminar(36, 37)} select public.fn_lgpd_concluir_pedidos();`);
    expect(um("select count(*) from public.lgpd_apagamentos_pendentes")).toBe("1");
    expect(estado(236)).toBe("processing|-");
    consumidos();
    tratarFila();
    expect(estado(236)).toBe("completed|-");
  });
});

describe("the files of a deleted record", () => {
  const foto = (n: number) => `${O}/avatars/${id(n)}.jpg`;
  it.each([["its photo", 40, foto(40)], ["the photo the team sent", 41, `${O}/avatars/manual/${id(41)}.png`]])(
    "%s goes with them, and the request waits for it", (_nome, n, caminho) => {
      sql(`${pessoa(n, "Com Foto")} update public.contacts set avatar_storage_path='${caminho}' where id='${id(n)}';
        ${pedido(200 + n, n)} ${eliminar(n)}`);
      expect(um("select bucket||'|'||object_path||'|'||status from public.storage_redaction_queue")).toBe(`whatsapp-media|${caminho}|pending`);
      consumidos();
      tratarFila();
      expect(estado(200 + n)).toBe("processing|-");
      sql("update public.storage_redaction_queue set status='deleted';");
      jaPassou();
      sql("select public.fn_lgpd_concluir_pedidos();");
      expect(estado(200 + n)).toBe("completed|-");
    });

  it("a path that is not this record's is left alone", () => {
    sql(`${pessoa(42, "Curiosa")} update public.contacts set avatar_storage_path='${O}/wa/de-outra-pessoa.ogg' where id='${id(42)}'; ${eliminar(42)}`);
    expect(um("select count(*) from public.storage_redaction_queue")).toBe("0");
  });

  it("one that cannot be removed gives up and warns, once, even with no request", () => {
    sql(`${pessoa(43, "Com Audio")} ${audio(43)} ${eliminar(43)}`);
    consumidos();
    tratarFila();
    const item = um("select id from public.lgpd_apagamentos_pendentes where etapa = 11");
    sql("update public.storage_redaction_queue set status='failed'; select public.fn_lgpd_concluir_pedidos(); select public.fn_lgpd_concluir_pedidos();");
    expect(um(`select status||'|'||last_error from public.lgpd_apagamentos_pendentes where id='${item}'`)).toBe("falhado|ficheiro por apagar");
    expect(um(`select string_agg(severity||'|'||status, ',') from public.agent_inbox_items where ref_id='${item}'`)).toBe("critical|open");
  });
});

describe("work that does not end", () => {
  it("an event nobody processes is waited for seven days, then it is a failure somebody sees", () => {
    sql(`${pessoa(50, "Evento Preso")} ${anonimizar(50)}
      ${evento(50, "preso", "pending")} update public.event_log set created_at = now() - interval '9 days' where payload->>'text' = 'preso';
      update public.event_log set status='done' where organization_id='${O}' and payload->>'text' is distinct from 'preso' and status = 'pending';
      update public.lgpd_apagamentos_pendentes set created_at = now() - interval '6 days';`);
    expect(passar()).toBe("adiado");
    sql("update public.lgpd_apagamentos_pendentes set created_at = now() - interval '8 days';");
    expect(passar()).toBe("falhou");
    expect(um("select last_error from public.lgpd_apagamentos_pendentes")).toMatch(/7 dias/);
    consumidos();
    expect(passar()).toBe("feito");
    expect(um(`select count(*) from public.event_log where organization_id='${O}' and payload->>'text' = 'preso'`)).toBe("0");
  });

  it("what gave up about a record deleted since is taken up again, and only that", () => {
    sql(`${pessoa(51, "Desistiu")} ${pessoa(52, "Desistiu Tambem")} ${evento(51, "por limpar")} ${eliminar(51)} ${eliminar(52)}
      update public.lgpd_apagamentos_pendentes set status='falhado', attempts=5, etapa=10;
      select public.fn_lgpd_retomar_apagamento('${O}','${id(51)}');`);
    expect(um("select string_agg(status||'|'||attempts||'|'||etapa, ',' order by status desc) from public.lgpd_apagamentos_pendentes")).toBe("pendente|0|1,falhado|5|10");
    consumidos();
    expect(passar()).toBe("feito");
    expect(um(`select count(*) from public.event_log where organization_id='${O}' and payload->>'text' = 'por limpar'`)).toBe("0");
  });
});

describe("the notice owed to the person", () => {
  const aviso = (n: number, situacao: string, tentativas = 0) => `
    insert into public.lgpd_requests (id, organization_id, request_type, source, status, due_at, result)
      values ('${id(n)}','${O}','redact','manual','${situacao}', now(), '{}');
    insert into public.lgpd_avisos_por_enviar (request_id, organization_id, email, tentativas, tentar_em)
      values ('${id(n)}','${O}','p${n}@invariant.test', ${tentativas}, now());`;

  it("five attempts, then the address goes and the request says it was not sent", () => {
    sql(aviso(260, "completed", 4));
    expect(um("select public.fn_lgpd_reclamar_aviso() ->> 'request_id'")).toBe(id(260));
    sql("update public.lgpd_avisos_por_enviar set tentar_em = now();");
    expect(um("select coalesce(public.fn_lgpd_reclamar_aviso()::text, 'nada')")).toBe("nada");
    expect(um("select count(*) from public.lgpd_avisos_por_enviar")).toBe("0");
    expect(um(`select result ->> 'art12_notice' from public.lgpd_requests where id='${id(260)}'`)).toBe("falha_no_envio");
  });

  it("the address of a request that ended without erasing goes; that of one still going stays", () => {
    sql(`${aviso(261, "failed")} ${aviso(262, "refused")} ${aviso(263, "expired")} ${aviso(264, "pending_review")} ${aviso(265, "completed")}
      select public.fn_lgpd_concluir_pedidos();`);
    expect(um("select string_agg(email, ',' order by email) from public.lgpd_avisos_por_enviar")).toBe("p264@invariant.test,p265@invariant.test");
  });
});

it("a record goes with the ones it absorbed, although one of those has a cancelled appointment", () => {
  sql(`${pessoa(60, "Principal")} ${pessoa(61, "Absorvida")}
    insert into public.calendar_appointments (id, organization_id, contact_id, conversation_id, title, starts_at, ends_at, status, cancelled_at)
      values ('${id(661)}','${O}','${id(61)}','${id(561)}','Consulta', now(), now() + interval '1 hour', 'cancelled', now());
    update public.contacts set is_merged_into='${id(60)}', merged_at=now() where id='${id(61)}';
    ${eliminar(60)}`);
  expect(um(`select count(*) from public.contacts where id in ('${id(60)}','${id(61)}')`)).toBe("0");
  expect(um(`select contact_id is null and conversation_id is null from public.calendar_appointments where id='${id(661)}'`)).toBe("t");
});

it("a merge suggestion about the person loses its text, although only the list of candidates cites the record", () => {
  sql(`${pessoa(70, "Sugerida")} ${pessoa(71, "Parecida")} ${pessoa(72, "Terceira")}
    insert into public.merge_queue (organization_id, candidates, reason, trigger_payload) values
      ('${O}', array['${id(70)}','${id(71)}']::uuid[], 'telefone', '{"nome":"Sugerida Silva"}'),
      ('${O}', array['${id(71)}','${id(72)}']::uuid[], 'telefone', '{"nome":"De Outros"}');
    ${anonimizar(70)}`);
  consumidos();
  tratarFila();
  expect(um(`select string_agg(coalesce(trigger_payload->>'nome','-'), ',' order by trigger_payload->>'nome') from public.merge_queue where organization_id='${O}'`)).toBe("De Outros,-");
});

it("the trail of a repaired deal keeps what was repaired, not the words written about the person", () => {
  sql(`${pessoa(75, "Com Reparo")} ${pessoa(76, "Vizinha Do Reparo")}
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id)
      select x.l::uuid, '${O}', s.pipeline_id, s.id, 'N', x.c::uuid from (values ('${id(775)}','${id(75)}'), ('${id(776)}','${id(76)}')) x(l, c)
        cross join lateral (select id, pipeline_id from public.crm_stages where organization_id='${O}' order by position limit 1) s;
    insert into public.api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
      select '${O}', 'data.repaired', 'crm_lead', x::uuid, true, '{"reason":"loss_leftover","before":{"lost_reason":"a Dona Reparo mudou de casa","value_cents":100}}' from unnest(array['${id(775)}','${id(776)}']) x;
    ${anonimizar(75)}`);
  consumidos();
  tratarFila();
  const antes = (n: number) => JSON.parse(um(`select metadata -> 'before' from public.api_audit_log where action='data.repaired' and resource_id='${id(n)}'`));
  expect(antes(775)).toEqual({ lost_reason: null, value_cents: 100 });
  expect(antes(776)).toEqual({ lost_reason: "a Dona Reparo mudou de casa", value_cents: 100 });
});

it("a deletion the agenda refuses is refused by the foreign key, by its name, whatever kind of appointment holds it", () => {
  const marcado = (n: number, ficha: number, estado: string, reserva: string) => `
    insert into public.calendar_appointments (id, organization_id, contact_id, owner_user_id, title, starts_at, ends_at, status, cancelled_at, participant_key, participant_name, service_operation_key, event_type_id, service_occurrence_id)
      values ('${id(n)}','${O}','${id(ficha)}','${EQUIPA}','Consulta', now() + interval '5 days', now() + interval '5 days 30 minutes', '${estado}', ${estado === "cancelled" ? "now()" : "null"}, ${reserva});`;
  sql(`${pessoa(80, "Com Consulta")} ${pessoa(81, "Com Reserva")} ${pessoa(82, "Que Fica")} ${pessoa(83, "Absorvida Com Consulta")}
    update public.contacts set is_merged_into = '${id(82)}', merged_at = now() where id = '${id(83)}';
    insert into public.calendar_event_types (id, organization_id, name, slug) values ('${id(890)}','${O}','Corte','corte');
    insert into public.calendar_service_occurrences (id, organization_id, event_type_id, starts_at, ends_at, booking_mode)
      values ('${id(891)}','${O}','${id(890)}', now() + interval '5 days', now() + interval '5 days 30 minutes', 'individual');
    alter table public.calendar_appointments disable trigger trg_calendar_service_appointment_guard;
    ${marcado(880, 80, "confirmed", "null, null, null, null, null")}
    ${marcado(881, 81, "cancelled", `'${id(81)}:primary', 'Com Reserva', 'corte-1', '${id(890)}', '${id(891)}'`)}
    ${marcado(883, 83, "confirmed", "null, null, null, null, null")}
    alter table public.calendar_appointments enable trigger trg_calendar_service_appointment_guard;`);
  const recusa = (n: number) => {
    try {
      return sql(`set role authenticated; select set_config('request.jwt.claims', '{"sub":"${EQUIPA}"}', false); ${eliminar(n)}`);
    } catch (e) {
      return String((e as { stderr?: string }).stderr ?? e);
    }
  };
  for (const n of [80, 81, 82]) expect(recusa(n), `record ${n}`).toContain("calendar_appointments_contact_id_fkey");
  expect(um(`select count(*) from public.contacts where id in ('${id(80)}','${id(81)}','${id(82)}','${id(83)}')`)).toBe("4");
});

it("no helper of the erasure can be called without signing in", () => {
  expect(um(`select coalesce(string_agg(proname, ','), '-') from pg_proc
    where pronamespace = 'public'::regnamespace and proname like 'fn\\_lgpd\\_%' and has_function_privilege('anon', oid, 'execute')`)).toBe("-");
});
