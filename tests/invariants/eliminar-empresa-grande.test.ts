/**
 * Deleting a company in one statement takes minutes on a large account, and a call to the database has 8 seconds
 * (PostgREST connects as `authenticator`, whose limit follows the role): it was cut short every time and nothing went.
 * The function now takes a large company in batches (migration 9839). Here each batch is made slow on purpose, so that a
 * few hundred records need several calls.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const id = (grupo: string, n = 1) => `98392000-${grupo}-4000-8000-${String(n).padStart(12, "0")}`;
const GRANDE = id("0000", 1);
const PEQUENA = id("0000", 2);
const VIZINHA = id("0000", 3);
const ATOR = id("1111");
const MOTIVO = "contract ended, in a test";
const slug = (org: string) => `inv-9839-e${org.slice(-1)}`;
const um = (consulta: string) => lastLine(sql(consulta));
/** One call, the way the server makes it: its role, and the limit PostgREST gives it. */
const pedir = (org: string) => JSON.parse(um(`set statement_timeout = '8s'; set role service_role;
  select public.fn_excluir_organizacao('${org}', '${ATOR}', '${slug(org)}', '${MOTIVO}', 'req-9839')`)) as { concluida?: false; contagens?: Record<string, number> };
const contactos = (org: string) => Number(um(`select count(*) from contacts where organization_id = '${org}'`));
const registos = (org: string, acao: string) => JSON.parse(um(`select coalesce(jsonb_agg(metadata order by created_at), '[]') from api_audit_log where resource_id = '${org}' and action = '${acao}'`)) as Record<string, never>[];

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${ATOR}', 'ator-9839@invariant.test');
    insert into organizations (id, slug, legal_name, display_name, status, suspended_kind, suspended_at)
      select o, 'inv-9839-e' || right(o::text, 1), 'E', 'E', 'suspended', 'administrativa', now() - interval '1 day' from unnest(array['${GRANDE}','${PEQUENA}','${VIZINHA}']::uuid[]) o;
    insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      select ('98392000-2222-4000-8000-' || right(o::text, 12))::uuid, o, 'inv-9839-e' || right(o::text, 1), '\\x00' from unnest(array['${GRANDE}','${PEQUENA}','${VIZINHA}']::uuid[]) o;
    create temp table fichas as select o, i, gen_random_uuid() as c, gen_random_uuid() as v
      from (values ('${GRANDE}'::uuid, 700), ('${PEQUENA}', 5), ('${VIZINHA}', 5)) e(o, n), generate_series(1, n) i;
    insert into contacts (id, organization_id, name, phone_number) select c, o, 'C' || i, '+35192' || right(o::text, 1) || lpad(i::text, 6, '0') from fichas;
    insert into conversations (id, organization_id, contact_id, channel_session_id) select v, o, c, ('98392000-2222-4000-8000-' || right(o::text, 12))::uuid from fichas;
    insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, sent_via, body)
      select o, v, ('98392000-2222-4000-8000-' || right(o::text, 12))::uuid, c, 'text', 'inbound', 'external_device', 'ola' from fichas;
    insert into crm_leads (organization_id, pipeline_id, stage_id, title, contact_id)
      select f.o, s.pipeline_id, s.id, 'N', f.c from fichas f cross join lateral (select id, pipeline_id from crm_stages where organization_id = f.o order by position limit 1) s;
    -- grows on its own, and the wipe of «clear data» does not know it
    insert into llm_calls (organization_id, provider, model, purpose, status) select o, 'p', 'm', 'agent_turn', 'ok' from fichas;
    insert into api_audit_log (organization_id, action, created_at) select o, 'test.action', now() - interval '2 days' from fichas;
    insert into webhook_events_log (organization_id, provider, raw_body, status) select o, 'waha', '{}', 'processed' from fichas;
    create function public.fn_teste_lento() returns trigger language plpgsql as $$ begin perform pg_sleep(1.6); return null; end $$;
    create trigger zz_teste_lento after delete on contacts referencing old table as apagadas for each statement execute function public.fn_teste_lento();
  `);
});

describe("a company too large for one call", () => {
  it("a live subscription is refused before anything goes", () => {
    sql(`insert into cobranca_planos (id, nome, preco_cents, intervalo) values ('${id("5555")}', 'P', 9700, 'mes');
      insert into cobranca_assinaturas (organization_id, plano_id, estado, provedor, provedor_cliente_id, modo, assinaturas_vivas, cancela_no_fim)
        values ('${GRANDE}', '${id("5555")}', 'ativa', 'stripe', 'cus_9839', 'teste', 1, false)`);
    expect(() => pedir(GRANDE)).toThrow(/organizacao_com_assinatura_viva/);
    expect(contactos(GRANDE)).toBe(700);
    expect(Number(um(`select count(*) from messages where organization_id = '${GRANDE}'`))).toBe(700);
    sql(`delete from cobranca_assinaturas where organization_id = '${GRANDE}'`);
  });

  it("goes a part at a time, keeps what it did, and may not return to work halfway", () => {
    expect(pedir(GRANDE)).toEqual({ concluida: false });
    const depoisDaPrimeira = contactos(GRANDE);
    expect(depoisDaPrimeira).toBeGreaterThan(0);
    expect(depoisDaPrimeira).toBeLessThan(700);
    expect(registos(GRANDE, "organization.deleted")).toEqual([]);
    expect(registos(GRANDE, "organization.deletion_started")).toMatchObject([{ slug: slug(GRANDE), contagens: { contatos: 700, mensagens: 700, leads: 700 } }]);
    expect(() => sql(`select fn_reativar_organizacao('${GRANDE}', 'administrativa', '${ATOR}')`)).toThrow(/organizacao_em_exclusao/);

    let chamadas = 1;
    let r = pedir(GRANDE);
    for (; r.concluida === false; r = pedir(GRANDE)) expect(++chamadas).toBeLessThan(20);
    expect(chamadas).toBeGreaterThan(1);
    // The tombstone says what there was at the start, not what the last call found.
    expect(r.contagens).toMatchObject({ contatos: 700, conversas: 700, mensagens: 700, leads: 700 });
    expect(registos(GRANDE, "organization.deleted")).toMatchObject([{ contagens: { contatos: 700, mensagens: 700 }, auditoria: { linhas: 700 } }]);
    expect(registos(GRANDE, "organization.deletion_started")).toHaveLength(1);
    expect(um(`select (select count(*) from organizations where id = '${GRANDE}') + (select count(*) from llm_calls where organization_id = '${GRANDE}')
      + (select count(*) from webhook_events_log where organization_id = '${GRANDE}')`)).toBe("0");
    // The trail stays, without the company.
    expect(Number(um("select count(*) from api_audit_log where action = 'test.action' and organization_id is null"))).toBe(700);
  });

  it("a small one goes whole, in one call, with nothing announced", () => {
    expect(pedir(PEQUENA)).toMatchObject({ slug: slug(PEQUENA), contagens: { contatos: 5 } });
    expect(registos(PEQUENA, "organization.deletion_started")).toEqual([]);
  });

  it("and the others keep everything, and can return to work", () => {
    expect(contactos(VIZINHA)).toBe(5);
    expect(Number(um(`select count(*) from api_audit_log where action = 'test.action' and organization_id = '${VIZINHA}'`))).toBe(5);
    expect(um(`select fn_reativar_organizacao('${VIZINHA}', 'administrativa', '${ATOR}') ->> 'changed'`)).toBe("true");
  });
});
