import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { tratarFila } from "./lgpd-fila";

/**
 * The unit of work is the item in the erasure queue: its rows, its files and whoever
 * was still writing. A request closes when no item and no file of its person is left.
 */
const O = "ed000000-0000-4000-8000-000000000001";
const PESSOA_DA_EQUIPA = "ed000000-0000-4000-8000-0000000000a1";
const CANAL = "ed000000-0000-4000-8000-0000000000d1";
const id = (n: number) => `ed000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const um = (q: string) => sql(q).trim();
const psql = (script: string) =>
  promisify(execFile)("docker", [
    "exec", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", "postgres",
    "-v", "ON_ERROR_STOP=1", "-tA", "-c", script,
  ]);
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pessoa = (n: number, nome: string) => `
  insert into public.contacts (id, organization_id, name, display_name) values ('${id(n)}','${O}','${nome}','${nome}');
  insert into public.conversations (id, organization_id, contact_id, channel_session_id) values ('${id(n + 500)}','${O}','${id(n)}','${CANAL}');`;
const negocio = (n: number, contato: number, titulo: string) => `
  insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id)
    select '${id(n)}', '${O}', pipeline_id, id, '${titulo}', '${id(contato)}'
      from public.crm_stages where organization_id = '${O}' order by position limit 1;`;
const mensagem = (n: number, texto: string, extra = "null", quando = "now()") => `
  insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, sent_via, body, media_storage_path, sent_at)
    values ('${O}','${id(n + 500)}','${CANAL}','${id(n)}','text','inbound','external_device','${texto}',${extra},${quando});`;
const anonimizar = (n: number) => `select public.fn_lgpd_cascade_redact_contact('${O}','${id(n)}',null);`;
const pedido = (n: number, ficha: string | null, resultado: string) => `
  insert into public.lgpd_requests (id, organization_id, request_type, source, contact_id, status, due_at, result)
    values ('${id(n)}','${O}','redact','manual',${ficha ? `'${ficha}'` : "null"},'processing', now(), '${resultado}');`;
const estado = (n: number) => um(`select status||'|'||coalesce(error_message,'-') from public.lgpd_requests where id='${id(n)}'`);
const consumidos = () => sql(`update public.event_log set status='done' where organization_id='${O}' and status in ('pending','processing');`);
const jaPassou = () => sql("update public.lgpd_apagamentos_pendentes set next_attempt_at = now() where status='pendente';");
const evento = (alvo: number, texto: string, chave = "gen_random_uuid()", quando = "now()") => `
  insert into public.event_log (id, organization_id, event_type, entity_kind, entity_id, payload, status, created_at)
    values (${chave}, '${O}','message.received','contact','${id(alvo)}','{"text":"${texto}"}','done',${quando});`;
const textoDoEvento = (texto: string) => um(`select count(*) from public.event_log where organization_id='${O}' and payload->>'text' = '${texto}'`);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${PESSOA_DA_EQUIPA}','a1-ed@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name) values ('${O}','ed','ED','ED');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${PESSOA_DA_EQUIPA}','${O}','admin',now());
    insert into public.channel_sessions (id, organization_id, webhook_secret_encrypted, waha_session_name) values ('${CANAL}','${O}','x','ed');
    insert into public.ai_agents (id, organization_id, name, system_prompt) values ('${id(901)}','${O}','a','p');
  `);
});
beforeEach(() => {
  sql("delete from public.lgpd_apagamentos_pendentes; delete from public.storage_redaction_queue;");
});

describe("a request closes only when nothing of its person is left", () => {
  it("a store request, that names no record", () => {
    sql(`${pessoa(10, "Da Loja")} ${anonimizar(10)} ${pedido(210, null, `{"aguarda_vinculos":true,"contact_id":"${id(10)}"}`)}
      select public.fn_lgpd_concluir_pedidos();`);
    expect(estado(210)).toBe("processing|-");
    consumidos();
    tratarFila();
    expect(estado(210)).toBe("completed|-");
  });

  it("a record it had absorbed is still in the queue", () => {
    sql(`${pessoa(12, "Principal")} ${pessoa(13, "Absorvida")}
      update public.contacts set is_merged_into='${id(12)}', merged_at=now() where id='${id(13)}';
      ${anonimizar(12)} ${pedido(212, id(12), '{"aguarda_vinculos":true}')}
      delete from public.lgpd_apagamentos_pendentes where contact_id='${id(12)}';
      select public.fn_lgpd_concluir_pedidos();`);
    expect(um(`select count(*) from public.lgpd_apagamentos_pendentes where contact_id='${id(13)}'`)).toBe("1");
    expect(estado(212)).toBe("processing|-");
    consumidos();
    tratarFila();
    expect(estado(212)).toBe("completed|-");
  });

  it("the record is deleted meanwhile", () => {
    sql(`${pessoa(14, "Eliminada Depois")} ${mensagem(14, "ola")} ${anonimizar(14)}
      ${pedido(214, id(14), `{"aguarda_vinculos":true,"contact_id":"${id(14)}"}`)}
      select public.fn_apagar_contato_com_historico('${id(14)}','${O}');`);
    expect(um(`select contact_id is null from public.lgpd_requests where id='${id(214)}'`)).toBe("t");
    sql("select public.fn_lgpd_concluir_pedidos();");
    expect(estado(214)).toBe("processing|-");
    consumidos();
    tratarFila();
    expect(estado(214)).toBe("completed|-");
  });

  it("a file still there holds it, a file that fails sends it to review, and resuming finishes it", () => {
    sql(`${pessoa(16, "Com Audio")} ${mensagem(16, "ouve", `'${O}/wa/16.ogg'`)} ${anonimizar(16)}
      ${pedido(216, id(16), `{"aguarda_vinculos":true,"contact_id":"${id(16)}"}`)}
      insert into public.storage_redaction_queue (organization_id, bucket, object_path) values ('${O}','whatsapp-media','${O}/wa/de-outra-pessoa.ogg');`);
    const ficheiro = (s: string) => sql(`update public.storage_redaction_queue set status='${s}' where object_path='${O}/wa/16.ogg';
      update public.lgpd_apagamentos_pendentes set next_attempt_at=now(); select public.fn_lgpd_concluir_pedidos();`);
    consumidos();
    tratarFila();
    expect(estado(216)).toBe("processing|-");
    ficheiro("failed");
    expect(estado(216)).toBe("pending_review|apagamento_por_concluir");
    // approved again: the worker resumes the work and marks the request as waiting
    sql(`update public.lgpd_requests set status='processing', error_message=null, result = result || '{"aguarda_vinculos":true}' where id='${id(216)}';
      select public.fn_lgpd_retomar_apagamento('${O}','${id(16)}');`);
    expect(um(`select status from public.storage_redaction_queue where object_path='${O}/wa/16.ogg'`)).toBe("pending");
    consumidos();
    tratarFila();
    expect(estado(216)).toBe("processing|-");
    // the other person's file is still pending: it is not this request's business
    ficheiro("deleted");
    expect(estado(216)).toBe("completed|-");
  });

  it("a request about nobody known goes to review instead of closing", () => {
    sql(`${pedido(218, null, '{"aguarda_vinculos":true}')} select public.fn_lgpd_concluir_pedidos();`);
    expect(estado(218)).toBe("pending_review|apagamento_por_concluir");
  });
});

describe("what is written during the walk", () => {
  it("an event that lands behind the cursor is emptied", () => {
    sql(`${pessoa(20, "Atras Do Cursor")}
      insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload, status)
        select '${O}','message.received','x',gen_random_uuid(),'{}','done' from generate_series(1,6000);
      ${anonimizar(20)}`);
    consumidos();
    const item = um("select public.fn_lgpd_reclamar_apagamento();");
    // until the walk is in the middle of the events
    while (um(`select etapa||'|'||(cursor_id is not null) from public.lgpd_apagamentos_pendentes where id='${item}'`) !== "9|true") {
      expect(um(`select public.fn_lgpd_apagamento_passo('${item}',0);`)).toBe("mais");
    }
    sql(evento(20, "atras", "'00000000-0000-4000-8000-0000000000ed'"));
    tratarFila();
    while (um(`select public.fn_lgpd_apagamento_passo('${item}');`) === "mais");
    expect(textoDoEvento("atras")).toBe("0");
    expect(um(`select count(*) from public.lgpd_apagamentos_pendentes`)).toBe("0");
  });

  it("a transaction still open when the walk passes is waited for", async () => {
    sql(`${pessoa(21, "Ainda Aberta")} ${anonimizar(21)}`);
    consumidos();
    const aberta = psql(`begin; ${evento(21, "aberta")} select pg_sleep(5); commit;`);
    await espera(600);
    tratarFila();
    expect(um("select etapa||'|'||attempts from public.lgpd_apagamentos_pendentes")).toBe("10|0");
    await aberta;
    jaPassou();
    tratarFila();
    expect(textoDoEvento("aberta")).toBe("0");
    expect(um("select count(*) from public.lgpd_apagamentos_pendentes")).toBe("0");
  }, 30_000);

  it("but one left open does not hold the erasure for ever", async () => {
    sql(`${pessoa(22, "Aberta Para Sempre")} ${anonimizar(22)}
      update public.lgpd_apagamentos_pendentes set created_at = now() - interval '61 minutes', juntado_em = now() - interval '61 minutes';`);
    consumidos();
    const aberta = psql(`begin; ${evento(22, "eterna")} select pg_sleep(4); commit;`);
    await espera(600);
    tratarFila();
    expect(um("select count(*) from public.lgpd_apagamentos_pendentes")).toBe("0");
    await aberta;
  }, 30_000);

  it("a row being inserted while the person is erased is emptied too", async () => {
    sql(pessoa(23, "Ao Mesmo Tempo"));
    const escreve = psql(`begin; insert into public.conversation_notes (organization_id, conversation_id, body) values ('${O}','${id(523)}','Ao Mesmo Tempo ligou');
      insert into public.crm_tasks (organization_id, contact_id, title) values ('${O}','${id(23)}','Ligar a Ao Mesmo Tempo');
      select pg_sleep(2); commit;`);
    await espera(500);
    sql(anonimizar(23));
    await escreve;
    consumidos();
    tratarFila();
    expect(um(`select body from public.conversation_notes where conversation_id='${id(523)}'`)).toBe("[nota interna anonimizada]");
    expect(um(`select title from public.crm_tasks where contact_id='${id(23)}'`)).toBe("Tarefa anonimizada");
  }, 30_000);
});

/** What the code of a turn writes, each with the person's words in it. */
const escritasDoTurno = (contato: string, conversa: string, lead: string, marca: string) => `
  insert into public.lead_checkpoints (organization_id, contact_id, conversation_id, rolling_summary, commitments, objections, next_action)
    values ('${O}','${contato}','${conversa}','${marca} resumo','["${marca}"]','["${marca}"]','${marca}');
  insert into public.lead_state (organization_id, contact_id, stage, qualification, next_action) values ('${O}','${contato}','new','{"a":"${marca}"}','${marca}')
    on conflict (organization_id, contact_id) do update set qualification = excluded.qualification, next_action = excluded.next_action;
  insert into public.lead_notes (organization_id, contact_id, headline, body) values ('${O}','${contato}','${marca}','${marca}');
  insert into public.agent_cases (organization_id, conversation_id, lead_id, title, summary, blocker, context_snapshot)
    values ('${O}','${conversa}','${lead}','${marca}','${marca}','${marca}','{"a":"${marca}"}');
  insert into public.crm_tasks (organization_id, contact_id, lead_id, title, description) values ('${O}','${contato}','${lead}','${marca}','${marca}');
  insert into public.conversation_notes (organization_id, conversation_id, body) values ('${O}','${conversa}','${marca}');
  insert into public.crm_proposals (organization_id, contact_id, lead_id, titulo, condicoes, drafted_by_agent_id, total_cents, moeda, numero, ano)
    values ('${O}','${contato}','${lead}','${marca}','${marca}','${id(901)}',10,'EUR',(select coalesce(max(numero),0)+1 from public.crm_proposals where organization_id='${O}'),2026);
  insert into public.crm_lead_scores (organization_id, lead_id, ai_probability, ai_probability_at, ai_probability_reason, ai_probability_evidence) values ('${O}','${lead}',50,now(),'${marca}','{"factors":[{"ancora":"${marca}"}]}')
    on conflict (lead_id) do update set ai_probability_reason = excluded.ai_probability_reason;
  insert into public.crm_lead_reactivations (organization_id, lead_id, expires_at, draft) values ('${O}','${lead}',now() + interval '1 day','${marca}');
  update public.conversations set last_message_preview='${marca}' where id='${conversa}';`;
const TABELAS_DO_TURNO = ["lead_checkpoints", "lead_state", "lead_notes", "agent_cases", "crm_tasks", "conversation_notes", "crm_proposals", "crm_lead_scores", "crm_lead_reactivations", "conversations"];
const comMarca = (marca: string) =>
  TABELAS_DO_TURNO.filter((t) => um(`select count(*) from public.${t} t where organization_id='${O}' and to_jsonb(t)::text like '%${marca}%'`) !== "0");

describe("an AI turn that was running when the person was erased", () => {
  const trabalho = (n: number, contato: number) => `
    insert into public.job_queue (id, organization_id, contact_id, kind, status, created_at, locked_at) values ('${id(n)}','${O}','${id(contato)}','inbound_turn','running', now() - interval '1 minute', now());`;

  it("control: the same writes about somebody else keep their text", () => {
    sql(`${pessoa(30, "Outra")} ${negocio(730, 30, "n")} ${escritasDoTurno(id(30), id(530), id(730), "MARCAVIVA")}`);
    expect(comMarca("MARCAVIVA")).toEqual(TABELAS_DO_TURNO);
  });

  it("what it writes afterwards has no text, and the work waits for it to end", () => {
    sql(`${pessoa(31, "Com Turno")} ${negocio(731, 31, "n")} ${trabalho(831, 31)} ${anonimizar(31)}`);
    consumidos();
    tratarFila();
    expect(um("select etapa from public.lgpd_apagamentos_pendentes")).toBe("10");
    sql(`${escritasDoTurno(id(31), id(531), id(731), "MARCATARDIA")}
      insert into public.outbound_copies (organization_id, channel_session_id, normalized_text, normalized_hash)
        values ('${O}','${CANAL}','marcatardia ola', public.fn_lgpd_resumo_da_copia('MARCATARDIA ola')),
               ('${O}','${CANAL}','bom dia', public.fn_lgpd_resumo_da_copia('Bom dia'));
      insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, sent_via, body)
        values ('${O}','${id(530)}','${CANAL}','${id(30)}','text','outbound','ai','Bom dia');
      update public.job_queue set status='done' where id='${id(831)}';`);
    expect(comMarca("MARCATARDIA")).toEqual([]);
    consumidos();
    jaPassou();
    tratarFila();
    expect(um("select count(*) from public.lgpd_apagamentos_pendentes")).toBe("0");
    // the copy sent to somebody else as well stays
    expect(um(`select string_agg(normalized_text, ',') from public.outbound_copies where organization_id='${O}'`)).toBe("bom dia");
  });

  it("a turn that hangs is waited for one hour, not for ever", () => {
    sql(`${pessoa(32, "Turno Preso")} ${trabalho(832, 32)} ${anonimizar(32)}`);
    consumidos();
    tratarFila();
    expect(um("select count(*) from public.lgpd_apagamentos_pendentes")).toBe("1");
    expect(um("select esperar_ate <= now() + interval '1 hour' from public.lgpd_apagamentos_pendentes")).toBe("t");
    sql("update public.lgpd_apagamentos_pendentes set esperar_ate = now(), next_attempt_at = now();");
    tratarFila();
    expect(um("select count(*) from public.lgpd_apagamentos_pendentes")).toBe("0");
  });

  it("when the record was deleted, what it writes on the deal that stays has no text", () => {
    sql(`${pessoa(33, "Eliminada Com Turno")} ${negocio(733, 33, "n")} ${trabalho(833, 33)}
      select public.fn_apagar_contato_com_historico('${id(33)}','${O}');
      insert into public.crm_tasks (organization_id, lead_id, title) values ('${O}','${id(733)}','MARCAORFA');
      insert into public.crm_tasks (organization_id, lead_id, title) values ('${O}','${id(730)}','MARCADEOUTRA');`);
    expect(comMarca("MARCAORFA")).toEqual([]);
    expect(comMarca("MARCADEOUTRA")).toEqual(["crm_tasks"]);
  });
});

describe("the guards on what is written after an erasure", () => {
  // Some of these tables are created after the migration's block in the baseline.
  it.each(["TEST_DB_TEMPLATE_UMA_APLICACAO", "TEST_DB_TEMPLATE"])("are on every table (%s)", async (molde) => {
    const banco = `inv_guardas_${molde.length}`;
    sql(`drop database if exists ${banco} with (force);`);
    sql(`create database ${banco} template ${process.env[molde]!};`);
    try {
      const { stdout } = await promisify(execFile)("docker", [
        "exec", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", banco, "-tA", "-c",
        "select tgrelid::regclass from pg_trigger where tgname = 'trg_zz_lgpd_depois_do_apagamento'",
      ]);
      expect(stdout.trim().split("\n").sort()).toEqual([
        "agent_case_chat_messages", "agent_case_events", "agent_cases", "agent_turn_traces", "ai_agent_runs",
        "before_send_traces", "calendar_appointments", "contact_field_proposals", "conversation_notes", "crm_lead_activities",
        "crm_lead_reactivations", "crm_lead_scores", "crm_leads", "crm_proposals", "crm_tasks", "demandas", "lead_checkpoints",
        "lead_field_proposals", "lead_notes", "lead_state", "lead_state_transitions", "llm_calls", "messages",
        "passagens_de_atendimento",
      ]);
    } finally {
      sql(`drop database if exists ${banco} with (force);`);
    }
  });
});

describe("what an erasure must not touch afterwards", () => {
  it("what a person of the team writes on the erased record", () => {
    sql(`${pessoa(40, "Com Equipa")} ${negocio(740, 40, "n")} ${anonimizar(40)}
      insert into public.crm_tasks (organization_id, contact_id, title, created_by) values ('${O}','${id(40)}','MARCAHUMANA','${PESSOA_DA_EQUIPA}');
      insert into public.conversation_notes (organization_id, conversation_id, body, created_by_user_id) values ('${O}','${id(540)}','MARCAHUMANA','${PESSOA_DA_EQUIPA}');
      insert into public.crm_proposals (organization_id, contact_id, lead_id, titulo, total_cents, moeda, numero, ano) values ('${O}','${id(40)}','${id(740)}','MARCAHUMANA',10,'EUR',9000,2026);`);
    consumidos();
    tratarFila();
    expect(comMarca("MARCAHUMANA")).toEqual(["crm_tasks", "conversation_notes", "crm_proposals"]);
  });

  it("what is written once the person writes again", () => {
    sql(`${pessoa(41, "Que Volta")} ${negocio(741, 41, "n")} ${anonimizar(41)}`);
    sql(`${mensagem(41, "voltei")} ${escritasDoTurno(id(41), id(541), id(741), "MARCANOVA")}`);
    consumidos();
    tratarFila();
    expect(comMarca("MARCANOVA")).toEqual(TABELAS_DO_TURNO);
    expect(um(`select body from public.messages where contact_id='${id(41)}'`)).toBe("voltei");
  });

  it("unless a turn from before the erasure is still running", () => {
    sql(`${pessoa(42, "Volta Com Turno")} ${negocio(742, 42, "n")}
      insert into public.job_queue (organization_id, contact_id, kind, status, created_at) values ('${O}','${id(42)}','inbound_turn','running', now() - interval '1 minute');
      ${anonimizar(42)}`);
    sql(`${mensagem(42, "voltei")}
      insert into public.lead_notes (organization_id, contact_id, headline, body) values ('${O}','${id(42)}','MARCAVELHA','MARCAVELHA');`);
    expect(comMarca("MARCAVELHA")).toEqual([]);
  });

  it("the update: the notes kept on the record itself go too, unless the person came back", () => {
    sql(`${pessoa(44, "Antiga Parada")} ${pessoa(45, "Antiga De Volta")} ${anonimizar(44)} ${anonimizar(45)}
      delete from public.lgpd_apagamentos_pendentes;
      set session_replication_role = replica;
      update public.contacts set anonymized_at = now() - interval '2 days', source_metadata = source_metadata - 'vinculos_redigidos',
        blocked_reason = 'MARCAFICHA', ai_authorized_reason = 'MARCAFICHA' where id in ('${id(44)}','${id(45)}');
      ${mensagem(45, "voltei", "null", "now() - interval '1 day'")}
      set session_replication_role = origin;
      select public.fn_lgpd_enfileirar_anonimizados_antigos();`);
    consumidos();
    tratarFila();
    expect(um(`select concat_ws(',', blocked_reason, ai_authorized_reason) from public.contacts where id='${id(44)}'`)).toBe("(anonimizado),(anonimizado)");
    expect(um(`select blocked_reason from public.contacts where id='${id(45)}'`)).toBe("MARCAFICHA");
  });

  it("the update: a record erased long ago whose person came back keeps the new part", () => {
    sql(`${pessoa(43, "Antiga")} ${mensagem(43, "antes", "null", "now() - interval '3 days'")} ${anonimizar(43)}
      delete from public.lgpd_apagamentos_pendentes;
      set session_replication_role = replica;
      update public.contacts set anonymized_at = now() - interval '2 days', source_metadata = source_metadata - 'vinculos_redigidos' where id='${id(43)}';
      insert into public.crm_tasks (organization_id, contact_id, title, created_at) values
        ('${O}','${id(43)}','MARCAANTIGA', now() - interval '3 days'), ('${O}','${id(43)}','MARCARECENTE', now());
      ${mensagem(43, "voltei", "null", "now() - interval '1 day'")}
      ${evento(43, "evento antigo", "gen_random_uuid()", "now() - interval '3 days'")}
      ${evento(43, "evento recente")}
      update public.conversations set last_message_preview='voltei', last_message_at = now() - interval '1 day' where id='${id(543)}';
      set session_replication_role = origin;
      select public.fn_lgpd_enfileirar_anonimizados_antigos();`);
    consumidos();
    tratarFila();
    expect(comMarca("MARCAANTIGA")).toEqual([]);
    expect(comMarca("MARCARECENTE")).toEqual(["crm_tasks"]);
    expect([textoDoEvento("evento antigo"), textoDoEvento("evento recente")]).toEqual(["0", "1"]);
    expect(um(`select last_message_preview from public.conversations where id='${id(543)}'`)).toBe("voltei");
    expect(um(`select count(*) from public.lgpd_apagamentos_pendentes where contact_id='${id(43)}'`)).toBe("0");
  });
});

describe("the queue under pressure", () => {
  const limpos = () => Number(um(`select count(*) from public.event_log where organization_id='${O}' and entity_id='${id(50)}' and metadata ? 'conteudo_esvaziado_em'`));

  it("a pass that keeps being cut works in smaller blocks", () => {
    sql(`${pessoa(50, "Blocos")} ${anonimizar(50)}
      delete from public.event_log where organization_id='${O}';
      insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload, status)
        select '${O}','message.received','contact','${id(50)}','{"text":"ola"}','done' from generate_series(1,6000);
      update public.lgpd_apagamentos_pendentes set etapa = 9, volta_desde = pg_snapshot_xmin(pg_current_snapshot());`);
    const passo = (tentativas: number) => {
      sql(`update public.lgpd_apagamentos_pendentes set attempts=${tentativas - 1}, next_attempt_at=now();`);
      const antes = limpos();
      sql(`select public.fn_lgpd_apagamento_passo(public.fn_lgpd_reclamar_apagamento(), 0);`);
      return limpos() - antes;
    };
    expect([passo(5), passo(3), passo(2), passo(1)]).toEqual([312, 1250, 2500, 1938]);
  });

  it("two sweepers at once: the second takes the next item without waiting", async () => {
    sql(`${pessoa(51, "Primeira")} ${pessoa(52, "Segunda")} ${anonimizar(51)} ${anonimizar(52)}
      update public.lgpd_apagamentos_pendentes set next_attempt_at = now() - interval '1 minute' where contact_id='${id(51)}';`);
    const primeiro = psql(`begin; select public.fn_lgpd_reclamar_apagamento(); select pg_sleep(3); commit;`);
    await espera(700);
    const inicio = Date.now();
    const segundo = um("set statement_timeout='2s'; select contact_id from public.lgpd_apagamentos_pendentes where id = public.fn_lgpd_reclamar_apagamento();").split("\n").pop();
    expect(segundo).toBe(id(52));
    expect(Date.now() - inicio).toBeLessThan(1900);
    await primeiro;
  }, 15_000);
});
