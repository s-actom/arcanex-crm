/**
 * 9850 — the stored responses and the sent copies are server-only, and a transcript chunk follows the
 * hidden-contact rule of its conversation, in the table and in the two definer searches.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_AGENT_B, GOV_MANAGER, GOV_ORG, countAs, seedGov, sql } from "./gov-helpers";

const id = (n: number) => `98500000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [CONTATO, CONVERSA, SESSAO, AGENTE, FONTE, VERSAO] = [id(1), id(2), id(3), id(4), id(5), id(6)] as const;
const VETOR = `('[' || array_to_string(array_fill(1, array[1536]), ',') || ']')::public.vector`;

const trechos = `select count(*) from public.ai_chunks where knowledge_source_id = '${FONTE}';`;
const busca = `select count(*) from public.retrieve_top_k_chunks('${GOV_ORG}', '${VERSAO}', ${VETOR}, 10, 0);`;
const buscaDasFontes = `select count(*) from public.fn_buscar_trechos_das_fontes('${GOV_ORG}', array['${FONTE}']::uuid[], ${VETOR}, 10, 0);`;

beforeAll(() => {
  seedGov();
  sql(`
    set session_replication_role = replica;
    update public.organizations set settings = settings
      || '{"visibility_mode":"own","crm":{"esconder_contatos_de_outros_vendedores":true}}'::jsonb where id = '${GOV_ORG}';
    insert into public.contacts (id, organization_id, name, created_by_user_id)
      values ('${CONTATO}', '${GOV_ORG}', 'Do B', '${GOV_AGENT_B}');
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, assignee_kind, assigned_to_user_id)
      values ('${CONVERSA}', '${GOV_ORG}', '${CONTATO}', '${SESSAO}', 'user', '${GOV_AGENT_B}');
    insert into public.ai_knowledge_sources (id, organization_id, agent_id, source_type, name)
      values ('${FONTE}', '${GOV_ORG}', '${AGENTE}', 'conversations', 'conversas');
    insert into public.ai_knowledge_versions (id, organization_id, agent_id, knowledge_source_id, version_number, embedding_model)
      values ('${VERSAO}', '${GOV_ORG}', '${AGENTE}', '${FONTE}', 1, 'text-embedding-3-small');
    update public.ai_knowledge_sources set active_kb_version_id = '${VERSAO}' where id = '${FONTE}';
    insert into public.ai_chunks (organization_id, knowledge_source_id, kb_version_id, position, content, content_hash, token_count, embedding, metadata)
      values ('${GOV_ORG}', '${FONTE}', '${VERSAO}', 0, 'transcript', 'h0', 1, ${VETOR}, '{"conversation_id":"${CONVERSA}"}'),
             ('${GOV_ORG}', '${FONTE}', '${VERSAO}', 1, 'document', 'h1', 1, ${VETOR}, '{}');
  `);
});

describe("receipts and sent copies", () => {
  it.each(["idempotency_keys", "outbound_copies"])("%s: no session and no anon, no policy", (tabela) => {
    for (const quem of [GOV_AGENT_A, GOV_MANAGER]) {
      expect(() => countAs(quem, `select count(*) from public.${tabela};`)).toThrow(/permission denied/);
      expect(() => countAs(quem, `delete from public.${tabela};`)).toThrow(/permission denied/);
    }
    expect(() => sql(`set role anon; select count(*) from public.${tabela};`)).toThrow(/permission denied/);
    expect(sql(`select count(*) from pg_policies where tablename = '${tabela}';`).trim()).toBe("0");
  });
});

const LEARNED = ["flywheel_distiller_proposals", "org_memory_versions", "org_memory_entries"];

describe("text the AI distils from conversations", () => {
  const read = (table: string) => `select count(*) from public.${table} where organization_id = '${GOV_ORG}';`;

  beforeAll(() => {
    sql(`
      insert into public.flywheel_distiller_proposals (organization_id, run_id, dataset, type, target, content, evidence)
        values ('${GOV_ORG}', '${id(7)}', 'd', 'playbook_bullet', 't', 'quote', '{}');
      insert into public.org_memory_versions (organization_id, version_number, content) values ('${GOV_ORG}', 1, 'quote');
      insert into public.org_memory_entries (organization_id, title, body, source) values ('${GOV_ORG}', 't', 'quote', 'flywheel');
    `);
  });

  it.each(LEARNED)("%s: read by the manager and the server, not by a restricted seller; option off, unchanged", (table) => {
    const settings = sql(`select settings::text from public.organizations where id = '${GOV_ORG}';`).trim();
    expect(countAs(GOV_AGENT_A, read(table))).toBe(0);
    expect(countAs(GOV_MANAGER, read(table))).toBe(1);
    expect(sql(`set role service_role; ${read(table)}`).trim().split("\n").pop()).toBe("1");
    try {
      sql(`update public.organizations set settings = settings #- '{crm,esconder_contatos_de_outros_vendedores}' where id = '${GOV_ORG}';`);
      expect(countAs(GOV_AGENT_A, read(table))).toBe(1);
    } finally {
      sql(`update public.organizations set settings = '${settings}'::jsonb where id = '${GOV_ORG}';`);
    }
  });
});

describe("transcript chunks", () => {
  it("option on: the restricted seller keeps the document and loses the transcript, on all three reads", () => {
    for (const leitura of [trechos, busca, buscaDasFontes]) {
      expect(countAs(GOV_AGENT_A, leitura)).toBe(1);
      expect(countAs(GOV_AGENT_B, leitura)).toBe(2);
      expect(countAs(GOV_MANAGER, leitura)).toBe(2);
    }
  });

  it("the server, which answers the customer, still finds everything", () => {
    for (const leitura of [trechos, busca, buscaDasFontes]) {
      expect(Number(sql(`set role service_role; ${leitura}`).trim().split("\n").pop())).toBe(2);
    }
  });

  const chunk = (position: number, conversation: string) =>
    `insert into public.ai_chunks (organization_id, knowledge_source_id, kb_version_id, position, content, content_hash, token_count, embedding, metadata)
       values ('${GOV_ORG}', '${FONTE}', '${VERSAO}', ${position}, 'x', 'h${position}', 1, ${VETOR}, '{"conversation_id":"${conversation}"}');`;

  it("a transcript whose conversation does not exist is never read by a restricted seller", () => {
    sql(chunk(10, id(999)) + chunk(11, "not-an-id"));
    for (const leitura of [trechos, busca, buscaDasFontes]) {
      expect(countAs(GOV_AGENT_A, leitura)).toBe(1);
      expect(countAs(GOV_AGENT_B, leitura)).toBe(2);
      expect(countAs(GOV_MANAGER, leitura)).toBe(4);
    }
    sql(`delete from public.ai_chunks where knowledge_source_id = '${FONTE}' and position >= 10;`);
  });

  it("10,000 deleted conversations take their transcripts in one statement, under the 8 s of a request", () => {
    const many = `select ('98600000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid as cid, n from generate_series(1, 10000) n`;
    sql(`
      set session_replication_role = replica;
      insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
        select cid, '${GOV_ORG}', '${CONTATO}', gen_random_uuid(), 'resolved' from (${many}) m;
      insert into public.ai_chunks (organization_id, knowledge_source_id, kb_version_id, position, content, content_hash, token_count, embedding, metadata)
        select '${GOV_ORG}', '${FONTE}', '${VERSAO}', 100 + n, 'x', 'm' || n, 1, ${VETOR}, jsonb_build_object('conversation_id', cid) from (${many}) m;
    `);
    sql(`set statement_timeout = '8s'; delete from public.conversations where id::text like '98600000-%';`);
    expect(Number(sql(`select count(*) from public.ai_chunks where knowledge_source_id = '${FONTE}';`).trim())).toBe(2);
  }, 120_000);

  it("option off: nothing changes", () => {
    sql(`update public.organizations set settings = settings #- '{crm,esconder_contatos_de_outros_vendedores}' where id = '${GOV_ORG}';`);
    for (const leitura of [trechos, busca, buscaDasFontes]) expect(countAs(GOV_AGENT_A, leitura)).toBe(2);
  });
});

describe("a deleted conversation", () => {
  it("takes its transcript and leaves the document", () => {
    sql(`delete from public.conversations where id = '${CONVERSA}';`);
    for (const leitura of [trechos, busca, buscaDasFontes]) expect(countAs(GOV_MANAGER, leitura)).toBe(1);
  });
});
