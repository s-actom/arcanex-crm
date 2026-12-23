/**
 * 9845 — WHAT POINTS AT A HIDDEN CONTACT IS HIDDEN TOO, and a new table with such a column is born with the rule.
 */
import { beforeAll, describe, expect, it } from "vitest";

import {
  GOV_AGENT_A, GOV_AGENT_B, GOV_MANAGER, GOV_ORG, GOV_PIPELINE, GOV_SESSION, GOV_STAGE, countAs, seedGov, sql,
  writeCountAs,
} from "./gov-helpers";

const id = (n: number) => `98450000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [CONTATO, LEAD, CONVERSA, COMPROMISSO, TAREFA, MINHA_TAREFA, MEU_COMPROMISSO, PROPOSTA] = [
  id(1), id(2), id(3), id(4), id(5), id(6), id(7), id(8),
] as const;
const PDF = `${GOV_ORG}/${PROPOSTA}.pdf`;

const contar = (tabela: string, coluna = "contact_id", valor = CONTATO) =>
  `select count(*) from public.${tabela} where ${coluna} = '${valor}';`;

/** table, column, value: one row of the colleague's contact in each. */
const FILHAS: [string, string, string][] = [
  ["contacts", "id", CONTATO],
  ["contact_phones", "contact_id", CONTATO],
  ["contact_identities", "contact_id", CONTATO],
  ["lead_notes", "contact_id", CONTATO],
  ["lead_state", "contact_id", CONTATO],
  ["voice_calls", "contact_id", CONTATO],
  ["crm_proposals", "contact_id", CONTATO],
  ["demandas", "contact_id", CONTATO],
  ["crm_tasks", "id", TAREFA],
  ["calendar_appointments", "id", COMPROMISSO],
  ["crm_leads", "id", LEAD],
  ["crm_lead_activities", "lead_id", LEAD],
  ["crm_proposal_items", "proposal_id", PROPOSTA],
  ["agent_inbox_items", "ref_id", CONTATO],
];
const ALTERAVEIS = ["contact_phones", "contact_identities", "voice_calls", "crm_proposals", "crm_tasks"] as const;

let antes = "";
const opcao = (ligada: boolean) =>
  sql(`update public.organizations set settings = '${antes}'::jsonb || ${
    ligada ? `'{"visibility_mode":"own","crm":{"esconder_contatos_de_outros_vendedores":true}}'::jsonb` : "'{}'::jsonb"
  } where id = '${GOV_ORG}';`);

beforeAll(() => {
  seedGov();
  antes = sql(`select settings::text from public.organizations where id = '${GOV_ORG}';`).trim().split("\n").pop()!;
  sql(`
    set session_replication_role = replica;
    insert into public.contacts (id, organization_id, name, phone_number) values ('${CONTATO}', '${GOV_ORG}', 'Do B', '+5511900009845');
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, owner_user_id, contact_id)
      values ('${LEAD}', '${GOV_ORG}', '${GOV_PIPELINE}', '${GOV_STAGE}', 'Do B', '${GOV_AGENT_B}', '${CONTATO}');
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
      values ('${CONVERSA}', '${GOV_ORG}', '${CONTATO}', '${GOV_SESSION}', 'closed');
    insert into public.contact_phones (organization_id, contact_id, phone_number, tipo) values ('${GOV_ORG}', '${CONTATO}', '+5511900009846', 'celular');
    insert into public.contact_identities (organization_id, contact_id, canal, identificador) values ('${GOV_ORG}', '${CONTATO}', 'instagram', 'do_b_9845');
    insert into public.lead_notes (organization_id, contact_id, headline, body) values ('${GOV_ORG}', '${CONTATO}', 'h', 'nota');
    insert into public.lead_state (organization_id, contact_id) values ('${GOV_ORG}', '${CONTATO}');
    insert into public.voice_calls (organization_id, contact_id, peer_phone, direction, status)
      values ('${GOV_ORG}', '${CONTATO}', '+5511900009845', 'inbound', 'ended');
    insert into public.crm_proposals (id, organization_id, contact_id, titulo) values ('${PROPOSTA}', '${GOV_ORG}', '${CONTATO}', 'p');
    insert into public.demandas (organization_id, contact_id) values ('${GOV_ORG}', '${CONTATO}');
    insert into public.crm_lead_activities (organization_id, lead_id, source_module, type) values ('${GOV_ORG}', '${LEAD}', 'crm', 'note');
    insert into public.crm_tasks (id, organization_id, contact_id, title, assigned_to) values
      ('${TAREFA}', '${GOV_ORG}', '${CONTATO}', 't', '${GOV_AGENT_B}'),
      ('${MINHA_TAREFA}', '${GOV_ORG}', '${CONTATO}', 'minha', '${GOV_AGENT_A}');
    insert into public.calendar_appointments (id, organization_id, owner_user_id, contact_id, title, starts_at, ends_at) values
      ('${COMPROMISSO}', '${GOV_ORG}', '${GOV_AGENT_B}', '${CONTATO}', 'c', now() + interval '1 day', now() + interval '25 hours'),
      ('${MEU_COMPROMISSO}', '${GOV_ORG}', '${GOV_AGENT_A}', '${CONTATO}', 'meu', now() + interval '3 day', now() + interval '73 hours');
    insert into public.crm_proposal_items (organization_id, proposal_id, descricao, position)
      values ('${GOV_ORG}', '${PROPOSTA}', 'item', 1);
    insert into public.agent_inbox_items (organization_id, kind, title, ref_kind, ref_id)
      values ('${GOV_ORG}', 'other', 'Do B', 'contact', '${CONTATO}');
    insert into storage.objects (bucket_id, name) values ('propostas', '${PDF}');
    -- Supabase has both; the test prelude has neither.
    alter table storage.objects enable row level security;
    set session_replication_role = origin;
    grant usage on schema storage to authenticated; grant select on storage.objects to authenticated;
  `);
});

const PDFS = `select count(*) from storage.objects where bucket_id = 'propostas' and name = '${PDF}';`;

describe("opção desligada: como hoje", () => {
  beforeAll(() => opcao(false));
  // The colleague's deal (and its timeline) is out of this seller's sight with or without the option.
  it.each(FILHAS.filter(([t]) => !t.startsWith("crm_lead")))("o vendedor lê %s", (tabela, coluna, valor) => {
    expect(countAs(GOV_AGENT_A, contar(tabela, coluna, valor))).toBeGreaterThan(0);
  });
  it("e o PDF", () => expect(countAs(GOV_AGENT_A, PDFS)).toBe(1));
});

describe("opção ligada", () => {
  beforeAll(() => opcao(true));

  it.each(FILHAS)("o vendedor não lê %s do contacto de um colega", (tabela, coluna, valor) => {
    expect(countAs(GOV_AGENT_A, contar(tabela, coluna, valor))).toBe(0);
  });
  it.each(FILHAS)("o gestor lê %s", (tabela, coluna, valor) => {
    expect(countAs(GOV_MANAGER, contar(tabela, coluna, valor))).toBeGreaterThan(0);
  });
  it.each(FILHAS)("o dono do contacto lê %s", (tabela, coluna, valor) => {
    expect(countAs(GOV_AGENT_B, contar(tabela, coluna, valor))).toBeGreaterThan(0);
  });
  it("nem o PDF", () => {
    expect(countAs(GOV_AGENT_A, PDFS)).toBe(0);
    expect(countAs(GOV_MANAGER, PDFS)).toBe(1);
  });
  it.each(ALTERAVEIS)("nem altera nem apaga %s", (tabela) => {
    const onde = `where contact_id = '${CONTATO}' and organization_id = '${GOV_ORG}'${tabela === "crm_tasks" ? ` and id = '${TAREFA}'` : ""}`;
    expect(writeCountAs(GOV_AGENT_A, `update public.${tabela} set organization_id = organization_id ${onde}`)).toBe(0);
    expect(writeCountAs(GOV_AGENT_A, `delete from public.${tabela} ${onde}`)).toBe(0);
  });
  it.each([["crm_tasks", MINHA_TAREFA], ["calendar_appointments", MEU_COMPROMISSO]])(
    "o que é dele continua visível: %s", (tabela, linha) => {
      expect(countAs(GOV_AGENT_A, contar(tabela, "id", linha))).toBe(1);
    });

  it("a hora ocupada continua a contar, sem dizer de quem", () => {
    const quantas = (quem: string) =>
      countAs(quem, `select count(*) from public.fn_agenda_ocupacao_escondida('${GOV_ORG}', '${GOV_AGENT_B}', now(), now() + interval '2 days');`);
    expect(quantas(GOV_AGENT_A)).toBe(1);
    expect(quantas(GOV_MANAGER)).toBe(0);
  });

  it("nem pela busca se sabe que o contacto existe", () => {
    const busca = (quem: string) =>
      countAs(quem, `select count(*) from public.fn_contatos_da_busca('${GOV_ORG}', 'do b', array['5511900009846']);`);
    expect(busca(GOV_AGENT_A)).toBe(0);
    expect(busca(GOV_AGENT_B)).toBe(1);
  });

  it("nem pela porta de alteração da agenda", () => {
    expect(() =>
      sql(`begin; select set_config('request.jwt.claims','{"sub":"${GOV_AGENT_A}","role":"authenticated"}',true);
        set local role authenticated;
        select public.fn_appointment_change('${GOV_ORG}', '${COMPROMISSO}', 1, '{"status":"cancelled"}'); rollback;`),
    ).toThrow(/appointment_do_colega/);
  });
});

/** Tables that hang from a contact and do NOT follow the rule, each with its written reason. */
const EXCECOES: Record<string, string> = {
  contacts: "the record itself: tenant_isolation_contacts_read asks the same function",
};

/** Derived from the schema, apart from the applier: a column naming the link, or a foreign key at any depth. */
const SEM_REGRA = `
  with recursive pendem(oid) as (
    select c.oid from pg_class c join pg_attribute a on a.attrelid = c.oid and not a.attisdropped
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m') and a.atttypid = 'uuid'::regtype
       and a.attname in ('contact_id','lead_id','crm_lead_id','conversation_id','ref_id','target_id','entity_id')
    union select 'public.contacts'::regclass::oid
    union select k.conrelid from pg_constraint k join pendem p on p.oid = k.confrelid where k.contype = 'f'
  )
  select coalesce(string_agg(c.relname, ',' order by c.relname), '')
    from pg_class c
   where c.oid in (select oid from pendem) and c.relnamespace = 'public'::regnamespace
     and c.relname not in (${Object.keys(EXCECOES).map((t) => `'${t}'`).join(",")})
     and (has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'update')
          or has_table_privilege('authenticated', c.oid, 'delete'))
     and (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
            and p.policyname like 'contacto\\_escondido\\_%') < 3;`;

describe("nenhuma tabela fica de fora", () => {
  it("toda tabela alcançável que pende de um contacto tem a regra, ou a exceção escrita", () => {
    expect(sql(SEM_REGRA).trim()).toBe("");
  });
  it.each([
    ["coluna", "contact_id uuid"],
    ["chave estrangeira com outro nome", "indicado_por uuid references public.contacts(id)"],
    ["neta", "proposta uuid references public.crm_proposals(id)"],
  ])("uma tabela nova ligada por %s é vista, e a provisionadora põe a regra", (_como, coluna) => {
    sql(`create table public.sonda_9845 (organization_id uuid not null references public.organizations(id), ${coluna});
         alter table public.sonda_9845 enable row level security;
         grant select on public.sonda_9845 to authenticated;`);
    try {
      expect(sql(SEM_REGRA).trim()).toBe("sonda_9845");
      sql(`select public.fn_proteger_modulo_provisionado();`);
      expect(sql(SEM_REGRA).trim()).toBe("");
    } finally {
      sql(`drop table public.sonda_9845;`);
    }
  });
});
