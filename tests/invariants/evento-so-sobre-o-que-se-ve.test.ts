/**
 * 9827 (M3) — A DIRECT `emit_event` FROM THE SESSION ONLY SPEAKS ABOUT WHAT THE CALLER SEES.
 *
 * An event can fire automations, and the engine does not check where it came from. Also 9826 (M1): a webhook
 * source never takes the path token of a channel.
 */
import { beforeAll, describe, expect, it } from "vitest";

import {
  GOV_AGENT_A, GOV_CONV_AGENT_B, GOV_CONV_UNASSIGNED, GOV_AGENT_B, GOV_LEAD, GOV_MANAGER, GOV_ORG, GOV_PIPELINE,
  GOV_SESSION, GOV_STAGE, lastLine, seedGov, sql,
} from "./gov-helpers";

const LEAD_DO_B = "98270000-0000-4000-8000-000000000001";

beforeAll(() => {
  seedGov();
  sql(`insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, owner_user_id)
         values ('${LEAD_DO_B}', '${GOV_ORG}', '${GOV_PIPELINE}', '${GOV_STAGE}', 'Do B', '${GOV_AGENT_B}')
         on conflict do nothing;`);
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
function direto(usuario: string, chamada: string): string {
  try {
    sql(`
      begin;
      select set_config('request.jwt.claims', '{"sub":"${usuario}","role":"authenticated"}', true);
      set local role authenticated;
      ${chamada};
      rollback;
    `);
    return "ok";
  } catch (error) {
    return /ERROR: {2}(\w+)/.exec((error as { stderr?: string }).stderr ?? "")?.[1] ?? String(error);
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
});

describe("uma fonte de captação não toma o token de um canal", () => {
  const criar = (token: string) => `insert into public.webhook_sources
    (organization_id, name, path_token, default_pipeline_id, default_stage_id)
    values ('${GOV_ORG}', 'M1', ${token}, '${GOV_PIPELINE}', '${GOV_STAGE}')`;
  const tokenDoCanal = `(select webhook_path_token from public.channel_sessions where id = '${GOV_SESSION}')`;

  it("recusa na criação e na troca", () => {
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
