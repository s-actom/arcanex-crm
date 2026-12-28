/**
 * 9827 (M3) — A DIRECT `emit_event` FROM THE SESSION ONLY SPEAKS ABOUT WHAT THE CALLER SEES.
 *
 * An event can fire automations, and the engine does not check where it came from. Also 9826 (M1): a webhook
 * source never takes the path token of a channel.
 */
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  GOV_AGENT_A, GOV_CONTACT_PROBE, GOV_CONV_AGENT_B, GOV_CONV_UNASSIGNED, GOV_AGENT_B, GOV_LEAD, GOV_MANAGER, GOV_ORG, GOV_PIPELINE,
  GOV_SESSION, GOV_STAGE, lastLine, seedGov, sql,
} from "./gov-helpers";

const LEAD_DO_B = "98270000-0000-4000-8000-000000000001";
const HORARIO_DO_B = "98270000-0000-4000-8000-000000000002";
const MENSAGEM_DO_B = "98270000-0000-4000-8000-000000000003";
const CONTATO_DO_B = "98270000-0000-4000-8000-000000000004";
const LEAD_DO_CONTATO = "98270000-0000-4000-8000-000000000005";
const CONVERSA_DO_A = "98270000-0000-4000-8000-000000000006";

beforeAll(() => {
  seedGov();
  sql(`insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, owner_user_id)
         values ('${LEAD_DO_B}', '${GOV_ORG}', '${GOV_PIPELINE}', '${GOV_STAGE}', 'Do B', '${GOV_AGENT_B}')
         on conflict do nothing;
       -- By default colleagues may act on each other's agenda, and then the appointment is visible by design.
       update public.organizations set settings = settings || '{"colegas_podem_mexer_na_agenda": false}' where id = '${GOV_ORG}';
       set session_replication_role = replica;
       insert into public.calendar_appointments (id, organization_id, owner_user_id, title, starts_at, ends_at)
         values ('${HORARIO_DO_B}', '${GOV_ORG}', '${GOV_AGENT_B}', 'Do B', now() + interval '1 day', now() + interval '25 hours');
       insert into public.messages (id, organization_id, conversation_id, contact_id, channel_session_id, direction, type)
         select '${MENSAGEM_DO_B}', organization_id, id, contact_id, channel_session_id, 'inbound', 'text'
           from public.conversations where id = '${GOV_CONV_AGENT_B}';`);
});

/** "ok" or the error message of one statement run as the session user, always rolled back. */
function como(usuario: string, instrucao: string): string {
  return lastLine(
    sql(`
      begin;
      select set_config('request.jwt.claims', '{"sub":"${usuario}","role":"authenticated"}', true);
      create function pg_temp.tentar(q text) returns text language plpgsql as
        $f$ begin execute q; return 'ok'; exception when others then return sqlerrm; end $f$;
      set local role authenticated;
      select 'R:' || pg_temp.tentar($q$${instrucao}$q$);
      rollback;
    `).split("\nROLLBACK")[0]!,
  ).slice(2);
}

/** Direct call: the session role runs the statement with no wrapper function on the stack. */
function direto(usuario: string, chamada: string, lingua = ""): string {
  try {
    sql(`
      begin;
      ${lingua ? `set local lc_messages = '${lingua}';` : ""}
      select set_config('request.jwt.claims', '{"sub":"${usuario}","role":"authenticated"}', true);
      set local role authenticated;
      ${chamada};
      rollback;
    `);
    return "ok";
  } catch (error) {
    const saida = (error as { stderr?: string }).stderr ?? "";
    const prefixo = lingua ? "ERREUR" : "ERROR";
    return new RegExp(`${prefixo}: {1,2}(\\w+)`).exec(saida)?.[1] ?? saida;
  }
}

const emitir = (tipo: string, kind: string, id: string, payload = "{}") =>
  `select public.emit_event('${tipo}','${kind}','${id}','${payload}','{}','${GOV_ORG}')`;

describe("evento sobre um negócio ou conversa que o agent não vê", () => {
  it.each([
    ["negócio", emitir("lead.stage_changed", "crm_lead", LEAD_DO_B)],
    ["negócio (kind antigo)", emitir("lead.tag_added", "lead", LEAD_DO_B)],
    ["negócio no payload", emitir("lead.created", "contact", GOV_SESSION, `{"lead_id":"${LEAD_DO_B}"}`)],
    ["conversa", emitir("conversation.transferred", "conversation", GOV_CONV_AGENT_B)],
    ["conversa no payload", emitir("contact.tag_added", "contact", GOV_SESSION, `{"conversation_id":"${GOV_CONV_AGENT_B}"}`)],
    ["fn_log_event", `select public.fn_log_event('${GOV_ORG}','lead.created','{"lead_id":"${LEAD_DO_B}"}')`],
  ])("recusa: %s", (_nome, chamada) => {
    expect(direto(GOV_AGENT_A, chamada)).toBe("entity_not_visible");
  });

  it.each([["message.failed"], ["order.paid"], ["hotelaria.checkin"]])("o tipo %s é do servidor", (tipo) => {
    expect(direto(GOV_AGENT_A, emitir(tipo, "contact", GOV_SESSION))).toBe("reserved_event_type");
  });

  it.each([
    ["o próprio dono", GOV_AGENT_B, emitir("lead.stage_changed", "crm_lead", LEAD_DO_B)],
    ["a gestora", GOV_MANAGER, emitir("lead.stage_changed", "crm_lead", LEAD_DO_B)],
    ["negócio sem dono", GOV_AGENT_A, emitir("lead.created", "crm_lead", GOV_LEAD)],
    ["conversa sem dono", GOV_AGENT_A, emitir("conversation.claimed", "conversation", GOV_CONV_UNASSIGNED)],
  ])("aceita: %s", (_nome, usuario, chamada) => {
    expect(direto(usuario, chamada)).toBe("ok");
  });

  it("um caminho com outra função na pilha não é verificado de novo (gatilhos e funções da base)", () => {
    expect(como(GOV_AGENT_A, emitir("lead.stage_changed", "crm_lead", LEAD_DO_B))).toBe("ok");
  });

  it("nem uma pilha de só duas molduras que não seja a de `fn_log_event`", () => {
    sql(`create or replace function public.sonda_9827_emite(p uuid) returns uuid language sql security definer
           set search_path = public as
           $f$ select public.emit_event('lead.stage_changed','crm_lead',p,'{}','{}','${GOV_ORG}') $f$;
         grant execute on function public.sonda_9827_emite(uuid) to authenticated;`);
    try {
      expect(direto(GOV_AGENT_A, `select public.sonda_9827_emite('${LEAD_DO_B}')`)).toBe("ok");
    } finally {
      sql(`drop function public.sonda_9827_emite(uuid);`);
    }
  });
});

describe("com «esconder contactos de outros vendedores» ligado", () => {
  const sobreOContato = emitir("contact.tag_added", "contact", CONTATO_DO_B);
  const noPayload = emitir("ai.handoff_triggered", "conversation", CONVERSA_DO_A, `{"contact_id":"${CONTATO_DO_B}"}`);
  let antes = "";

  beforeAll(() => {
    antes = lastLine(sql(`select settings::text from public.organizations where id = '${GOV_ORG}';`));
    sql(`set session_replication_role = replica;
         insert into public.contacts (id, organization_id, name, phone_number)
           values ('${CONTATO_DO_B}', '${GOV_ORG}', 'Do B', '+5511900009827');
         insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assigned_at)
           values ('${CONVERSA_DO_A}', '${GOV_ORG}', '${GOV_CONTACT_PROBE}', '${GOV_SESSION}', 'closed', '${GOV_AGENT_A}', now());
         insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, owner_user_id, contact_id)
           values ('${LEAD_DO_CONTATO}', '${GOV_ORG}', '${GOV_PIPELINE}', '${GOV_STAGE}', 'Do contacto', '${GOV_AGENT_B}', '${CONTATO_DO_B}');`);
  });
  const opcao = (ligada: boolean) =>
    sql(`update public.organizations set settings = '${antes}'::jsonb || ${
      ligada ? `'{"visibility_mode":"own","crm":{"esconder_contatos_de_outros_vendedores":true}}'::jsonb` : "'{}'::jsonb"
    } where id = '${GOV_ORG}';`);
  afterAll(() => opcao(false));

  // Without this, the payload case could be refused by the conversation and never reach the contact_id check.
  it("a conversa usada no caso do payload é visível para ele", () => {
    opcao(true);
    expect(direto(GOV_AGENT_A, emitir("ai.handoff_triggered", "conversation", CONVERSA_DO_A))).toBe("ok");
  });

  it.each([["como entidade", sobreOContato], ["no payload", noPayload]])("recusa o contacto alheio %s", (_n, chamada) => {
    opcao(true);
    expect(direto(GOV_AGENT_A, chamada)).toBe("entity_not_visible");
  });

  it.each([["o vendedor do contacto", GOV_AGENT_B], ["a gestora", GOV_MANAGER]])("aceita: %s", (_n, usuario) => {
    opcao(true);
    expect(direto(usuario, sobreOContato)).toBe("ok");
  });

  it.each([["como entidade", sobreOContato], ["no payload", noPayload]])("sem a opção nada muda: %s", (_n, chamada) => {
    opcao(false);
    expect(direto(GOV_AGENT_A, chamada)).toBe("ok");
  });
});

describe("o mesmo id escrito de outra forma, ou noutro campo", () => {
  const comPayload = (payload: string) => emitir("contact.tag_added", "contact", GOV_SESSION, payload);

  it.each([
    ["sem hífenes", `{"lead_id":"${LEAD_DO_B.replaceAll("-", "")}"}`],
    ["entre chavetas", `{"lead_id":"{${LEAD_DO_B}}"}`],
    ["com espaços", `{"lead_id":" ${LEAD_DO_B} "}`],
    ["numa lista", `{"lead_id":["${LEAD_DO_B}"]}`],
    ["num objeto", `{"conversation_id":{"id":"${GOV_CONV_AGENT_B}"}}`],
    ["vazio", `{"lead_id":""}`],
    ["compromisso sem hífenes", `{"appointment_id":"${HORARIO_DO_B.replaceAll("-", "")}"}`],
    ["mensagem entre chavetas", `{"message_id":"{${MENSAGEM_DO_B}}"}`],
  ])("um id fora do formato é recusado: %s", (_nome, payload) => {
    expect(direto(GOV_AGENT_A, comPayload(payload))).toBe("payload_id_invalid");
  });

  it.each([
    ["em maiúsculas", comPayload(`{"lead_id":"${LEAD_DO_B.toUpperCase()}"}`)],
    ["tipo desconhecido", emitir("lead.stage_changed", "deal", LEAD_DO_B)],
    ["tipo de outra entidade", emitir("contact.tag_added", "contact", LEAD_DO_B)],
    ["lead_id com o id de uma conversa", comPayload(`{"lead_id":"${GOV_CONV_AGENT_B}"}`)],
    ["compromisso no payload", comPayload(`{"appointment_id":"${HORARIO_DO_B}"}`)],
    ["mensagem no payload", comPayload(`{"message_id":"${MENSAGEM_DO_B}"}`)],
    ["mensagem recebida no payload", comPayload(`{"inbound_message_id":"${MENSAGEM_DO_B}"}`)],
  ])("o negócio ou a conversa de outro é procurado em todas as tabelas: %s", (_nome, chamada) => {
    expect(direto(GOV_AGENT_A, chamada)).toBe("entity_not_visible");
  });

  it("um id nulo no payload continua a passar", () => {
    expect(direto(GOV_AGENT_A, comPayload('{"lead_id":null,"conversation_id":null}'))).toBe("ok");
  });
});

describe("com as mensagens do Postgres noutra língua", () => {
  // The image ships the translations but not the locale; without it `lc_messages` cannot change.
  // French because the images of Postgres 15 and 17 both have it; the one of 15 has no pt_BR.
  beforeAll(() => {
    execFileSync("docker", ["exec", "-u", "root", process.env.TEST_DB_CONTAINER!,
      "localedef", "--no-archive", "-i", "fr_FR", "-f", "UTF-8", "fr_FR.UTF-8"]);
  });

  it.each([
    ["emit_event", emitir("lead.stage_changed", "crm_lead", LEAD_DO_B)],
    ["fn_log_event", `select public.fn_log_event('${GOV_ORG}','lead.created','{"lead_id":"${LEAD_DO_B}"}')`],
  ])("a chamada direta continua a ser verificada: %s", (_nome, chamada) => {
    expect(direto(GOV_AGENT_A, chamada, "fr_FR.UTF-8")).toBe("entity_not_visible");
  });
});

describe("uma fonte de captação não toma o token de um canal", () => {
  const criar = (token: string) => `insert into public.webhook_sources
    (organization_id, name, path_token, default_pipeline_id, default_stage_id)
    values ('${GOV_ORG}', 'M1', ${token}, '${GOV_PIPELINE}', '${GOV_STAGE}')`;

  it("recusa na criação e na troca", () => {
    // Since 9790 no session reads the token of a channel: whoever got hold of it otherwise is still refused.
    const tokenDoCanal = `'${sql(`select webhook_path_token from public.channel_sessions where id = '${GOV_SESSION}';`).trim()}'`;
    expect(como(GOV_MANAGER, criar(tokenDoCanal))).toBe("webhook_source_path_token_reserved");
    expect(como(GOV_MANAGER, `do $$ begin ${criar("repeat('m',40)")};
      update public.webhook_sources set path_token = ${tokenDoCanal} where path_token = repeat('m',40); end $$`)).toBe(
      "webhook_source_path_token_reserved",
    );
  });

  it("um token próprio continua a entrar", () => {
    expect(como(GOV_MANAGER, criar("repeat('n',40)"))).toBe("ok");
  });
});
