/**
 * 9845 — WHAT POINTS AT A HIDDEN CONTACT IS HIDDEN TOO, and a new table with such a column is born with the rule.
 */
import { beforeAll, describe, expect, it } from "vitest";

import {
  GOV_AGENT_A, GOV_AGENT_B, GOV_MANAGER, GOV_ORG, GOV_PIPELINE, GOV_SESSION, GOV_STAGE, countAs, lastLine, seedGov, sql,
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
  // Since 9793 no session reads the file, whatever the option: the server signs the link.
  it("o PDF não sai pela sessão, em nenhum papel", () => {
    expect([GOV_AGENT_A, GOV_AGENT_B, GOV_MANAGER].map((quem) => countAs(quem, PDFS))).toEqual([0, 0, 0]);
    expect(lastLine(sql(PDFS))).toBe("1");
  });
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
  it("nem o PDF", () => expect(countAs(GOV_AGENT_A, PDFS)).toBe(0));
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
     -- 9847: read always; create, change and delete exactly where a permissive policy lets a session do it.
     and exists (
       select 1 from (values ('select'), ('insert'), ('update'), ('delete')) v(cmd)
        -- 9856: the history of the deal records what the person has just done, a deal handed over included.
        where (v.cmd, c.relname) <> ('insert', 'crm_lead_activities') and (v.cmd = 'select' or exists (select 1 from pg_policies p where p.schemaname = 'public'
                 and p.tablename = c.relname and p.permissive = 'PERMISSIVE' and p.cmd in (upper(v.cmd), 'ALL')))
          is distinct from exists (select 1 from pg_policies q where q.schemaname = 'public'
                 and q.tablename = c.relname and q.policyname = 'contacto_escondido_' || v.cmd));`;

describe("nenhuma tabela fica de fora", () => {
  it("uma migração que abre a escrita depois é vista, e a provisionadora fecha-a", () => {
    sql(`create table public.sonda_9845 (organization_id uuid not null references public.organizations(id), contact_id uuid);
         alter table public.sonda_9845 enable row level security;
         grant select, update, delete on public.sonda_9845 to authenticated;
         create policy le on public.sonda_9845 for select using (true);
         select public.fn_proteger_modulo_provisionado();`);
    try {
      expect(sql(SEM_REGRA).trim()).toBe("");
      sql(`create policy muda on public.sonda_9845 for update using (true);`);
      expect(sql(SEM_REGRA).trim()).toBe("sonda_9845");
      sql(`select public.fn_proteger_modulo_provisionado(); drop policy muda on public.sonda_9845;`);
      // A rule left behind is as wrong as one missing, and applying again removes it.
      expect(sql(SEM_REGRA).trim()).toBe("sonda_9845");
      sql(`select public.fn_proteger_modulo_provisionado();`);
      expect(sql(SEM_REGRA).trim()).toBe("");
    } finally {
      sql(`drop table public.sonda_9845;`);
    }
  });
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

/** Rows linked only by the deal, only by the conversation, or only by a reference with a kind. */
describe("9847 — ligações sem contacto na linha", () => {
  const [SO_NEGOCIO, SO_CONVERSA, PARTILHADO, CASO, ENCOMENDA, DEMANDA, CHAMADA, MENSAGEM, SEGUIMENTO, OUTRO_CONTATO] =
    [21, 22, 23, 24, 25, 26, 27, 28, 29, 30].map(id) as [string, string, string, string, string, string, string, string, string, string];
  const TIPOS: [string, () => string][] = [
    ["contact", () => CONTATO], ["lead", () => LEAD], ["conversation", () => CONVERSA], ["appointment", () => COMPROMISSO],
    ["proposal", () => PROPOSTA], ["task", () => TAREFA], ["agent_case", () => CASO], ["order", () => ENCOMENDA],
    ["demanda", () => DEMANDA], ["voice_call", () => CHAMADA], ["message", () => MENSAGEM],
    ["followup_enrollment", () => SEGUIMENTO], ["tipo_que_ninguem_conhece", () => id(99)],
  ];
  const NO_PAYLOAD: [string, () => string][] = [["contact_id", () => CONTATO], ["lead_id", () => LEAD], ["conversation_id", () => CONVERSA]];
  const aviso = (tipo: string) => `select count(*) from public.agent_inbox_items where organization_id = '${GOV_ORG}' and ref_kind = '${tipo}';`;
  const evento = (tipo: string) => `select count(*) from public.event_log where event_type = 'sonda.${tipo}';`;

  beforeAll(() => {
    sql(`
      set session_replication_role = replica;
      insert into public.crm_tasks (id, organization_id, lead_id, title, assigned_to)
        values ('${SO_NEGOCIO}', '${GOV_ORG}', '${LEAD}', 'só negócio', '${GOV_AGENT_B}');
      insert into public.conversation_notes (id, organization_id, conversation_id, body)
        values ('${SO_CONVERSA}', '${GOV_ORG}', '${CONVERSA}', 'só conversa');
      insert into public.contacts (id, organization_id, name) values ('${OUTRO_CONTATO}', '${GOV_ORG}', 'outro');
      insert into public.crm_leads (organization_id, pipeline_id, stage_id, title, owner_user_id, contact_id)
        values ('${GOV_ORG}', '${GOV_PIPELINE}', '${GOV_STAGE}', 'outro', '${GOV_AGENT_B}', '${OUTRO_CONTATO}');
      insert into public.calendar_appointments (id, organization_id, owner_user_id, contact_id, title, starts_at, ends_at)
        values ('${PARTILHADO}', '${GOV_ORG}', '${GOV_AGENT_B}', '${OUTRO_CONTATO}', 'com ajuda', now() + interval '9 day', now() + interval '217 hours');
      insert into public.calendar_appointment_responsibles (organization_id, appointment_id, user_id)
        values ('${GOV_ORG}', '${PARTILHADO}', '${GOV_AGENT_A}');
      insert into public.agent_cases (id, organization_id, conversation_id, title, summary, blocker)
        values ('${CASO}', '${GOV_ORG}', '${CONVERSA}', 'c', 's', 'b');
      insert into public.orders (id, organization_id, contact_id, external_id, external_provider, status, total_cents, ordered_at)
        values ('${ENCOMENDA}', '${GOV_ORG}', '${CONTATO}', '9847', 'external', 'paid', 1, now());
      insert into public.demandas (id, organization_id, contact_id) values ('${DEMANDA}', '${GOV_ORG}', '${CONTATO}');
      insert into public.voice_calls (id, organization_id, contact_id, peer_phone, direction, status)
        values ('${CHAMADA}', '${GOV_ORG}', '${CONTATO}', '+5511900009847', 'inbound', 'ended');
      insert into public.messages (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction)
        values ('${MENSAGEM}', '${GOV_ORG}', '${CONVERSA}', '${GOV_SESSION}', '${CONTATO}', 'text', 'inbound');
      insert into public.followup_enrollments (id, organization_id, pointer_id, version_id, contact_id, current_node_id)
        values ('${SEGUIMENTO}', '${GOV_ORG}', '${id(98)}', '${id(97)}', '${CONTATO}', 'n');
      ${TIPOS.map(([tipo, ref]) => `
        insert into public.agent_inbox_items (organization_id, kind, title, ref_kind, ref_id)
          values ('${GOV_ORG}', 'other', 't', '${tipo}', '${ref()}');
        insert into public.event_log (organization_id, event_type, entity_kind, entity_id)
          values ('${GOV_ORG}', 'sonda.${tipo}', '${tipo}', '${ref()}');`).join("")}
      insert into public.agent_inbox_items (organization_id, kind, title, ref_kind, ref_id)
        values ('${GOV_ORG}', 'other', 't', 'channel_session', '${GOV_SESSION}');
      ${NO_PAYLOAD.map(([campo, ref]) => `
        insert into public.event_log (organization_id, event_type, entity_kind, payload)
          values ('${GOV_ORG}', 'payload.${campo}', 'organization', jsonb_build_object('${campo}', '${ref()}'));`).join("")}
    `);
  });

  const doPayload = (campo: string) => `select count(*) from public.event_log where event_type = 'payload.${campo}';`;
  const SO_UMA_LIGACAO = [
    ["crm_tasks", () => SO_NEGOCIO], ["conversation_notes", () => SO_CONVERSA],
  ] as const;

  describe("opção desligada", () => {
    beforeAll(() => opcao(false));
    // Since 9793 a notice follows what it points to. The colleague's deal is out of this seller's
    // sight with or without the option, and a kind nobody classified is for who manages.
    const SO_GESTAO = ["lead", "order", "demanda", "voice_call", "message", "tipo_que_ninguem_conhece"];
    it.each(TIPOS.filter(([tipo]) => !SO_GESTAO.includes(tipo)))("o vendedor lê o aviso de tipo %s", (tipo) => {
      expect(countAs(GOV_AGENT_A, aviso(tipo))).toBeGreaterThan(0);
    });
    it.each(SO_GESTAO)("o aviso de tipo %s é só da gestão", (tipo) => {
      expect(countAs(GOV_AGENT_A, aviso(tipo))).toBe(0);
      expect(countAs(GOV_MANAGER, aviso(tipo))).toBeGreaterThan(0);
    });
    it("e cria um negócio sobre qualquer contacto", () => expect(criaNegocio(CONTATO)).toBe(1));
  });

  describe("opção ligada", () => {
    beforeAll(() => opcao(true));
    it.each(TIPOS)("o vendedor não lê o aviso nem o evento de tipo %s", (tipo) => {
      expect(countAs(GOV_AGENT_A, aviso(tipo))).toBe(0);
      expect(countAs(GOV_AGENT_A, evento(tipo))).toBe(0);
    });
    it.each(TIPOS)("o gestor continua a ler o tipo %s", (tipo) => {
      expect(countAs(GOV_MANAGER, aviso(tipo))).toBeGreaterThan(0);
      expect(countAs(GOV_MANAGER, evento(tipo))).toBeGreaterThan(0);
    });
    it.each(NO_PAYLOAD)("nem o evento que só diz %s no payload", (campo) => {
      expect(countAs(GOV_AGENT_A, doPayload(campo))).toBe(0);
      expect(countAs(GOV_MANAGER, doPayload(campo))).toBe(1);
    });
    // Both doors run as definer, so the table rules do not reach them.
    it("nem fecha a passagem de atendimento, nem a porta dos eventos aceita a proposta", () => {
      // The events door is internal: no role may call it, so only the claims are set.
      const chama = (quem: string, chamada: string, papel = "authenticated") =>
        sql(`begin; set session_replication_role = replica;
             insert into public.passagens_de_atendimento (organization_id, contact_id, conversation_id, motor, origem, motivo_codigo, body)
               values ('${GOV_ORG}', '${CONTATO}', '${CONVERSA}', 'crm', 'pedido_explicito', 'requested_human', 'b');
             set local session_replication_role = origin;
             select set_config('request.jwt.claims','{"sub":"${quem}","role":"authenticated"}',true);
             ${papel ? `set local role ${papel};` : ""}
             select ${chamada}; rollback;`).split("\n").filter((l) => /^(\d+|t|f)$/.test(l.trim())).pop();
      const passagem = `public.fn_passagem_devolvida('${GOV_ORG}', '${CONVERSA}')`;
      const porta = `public.fn_sessao_ve_a_entidade('${GOV_ORG}', '${PROPOSTA}')`;
      expect([chama(GOV_AGENT_A, passagem), chama(GOV_MANAGER, passagem)]).toEqual(["0", "1"]);
      // The second half of the same door: the notice in the Central.
      const aviso = (quem: string) =>
        sql(`begin; set session_replication_role = replica;
             insert into public.agent_inbox_items (organization_id, kind, title, ref_kind, ref_id, status)
               values ('${GOV_ORG}', 'handoff', 'porta', 'conversation', '${CONVERSA}', 'open');
             set local session_replication_role = origin;
             select set_config('request.jwt.claims','{"sub":"${quem}","role":"authenticated"}',true);
             set local role authenticated;
             select ${passagem};
             reset role;
             select 'aviso=' || status from public.agent_inbox_items where title = 'porta'; rollback;`).match(/aviso=(\w+)/)![1];
      expect([aviso(GOV_AGENT_A), aviso(GOV_MANAGER)]).toEqual(["open", "resolved"]);
      expect([chama(GOV_AGENT_A, porta, ""), chama(GOV_MANAGER, porta, "")]).toEqual(["f", "t"]);
    });
    it("não assume a conversa de um contacto escondido sabendo o identificador", () => {
      const assume = (quem: string) =>
        sql(`begin; set session_replication_role = replica;
             update public.conversations set assigned_to_user_id = null, status = 'open' where id = '${CONVERSA}';
             set local session_replication_role = origin;
             select set_config('request.jwt.claims','{"sub":"${quem}","role":"authenticated"}',true);
             set local role authenticated;
             select 'n=' || count(*) from public.fn_conversation_assign('${GOV_ORG}', '${CONVERSA}', '${quem}', 'claim', null, true);
             rollback;`).match(/n=(\d+)/)![1];
      expect([assume(GOV_AGENT_A), assume(GOV_MANAGER)]).toEqual(["0", "1"]);
    });
    it.each([
      ["com responsáveis", (contato: string) => `public.fn_appointment_insert_with_responsibles('${GOV_ORG}', jsonb_build_object(
          'id', gen_random_uuid(), 'event_type_id', '${id(96)}', 'title', 't', 'starts_at', now() + interval '20 day',
          'ends_at', now() + interval '481 hours', 'time_zone', 'UTC', 'owner_user_id', '${GOV_AGENT_A}',
          'location_kind', 'in_person', 'contact_id', '${contato}'), '{}')`],
      ["serviço", (contato: string) => `public.fn_appointment_change('${GOV_ORG}', null, null, jsonb_build_object('create_service_booking',
          jsonb_build_object('operation_key', 'porta-${contato}', 'event_type_id', '${id(95)}', 'contact_id', '${contato}',
          'starts_at', (date_trunc('day', now() at time zone 'UTC') + interval '20 day 12 hours') at time zone 'UTC')))`],
    ])("a agenda (%s) não marca com um contacto escondido, e marca com um próprio", (_porta, chamada) => {
      const marca = (contato: string) =>
        sql(`begin; set session_replication_role = replica;
             insert into public.contacts (id, organization_id, name, created_by_user_id)
               values ('${id(94)}', '${GOV_ORG}', 'próprio', '${GOV_AGENT_A}');
             insert into public.calendar_event_types (id, organization_id, name, slug, duration_minutes)
               values ('${id(96)}', '${GOV_ORG}', 'Consulta', '${id(96)}', 60);
             insert into public.calendar_event_types (id, organization_id, name, slug, duration_minutes, minimum_notice_minutes, booking_window_days, service_enabled, booking_mode, service_timezone)
               values ('${id(95)}', '${GOV_ORG}', 'Serviço', '${id(95)}', 60, 0, 60, true, 'individual', 'UTC');
             insert into public.calendar_service_schedule (organization_id, event_type_id, on_date, timing_kind, start_minute)
               values ('${GOV_ORG}', '${id(95)}', (now() at time zone 'UTC')::date + 20, 'fixed', 720);
             insert into public.calendar_service_professionals (organization_id, event_type_id, user_id) values ('${GOV_ORG}', '${id(95)}', '${GOV_AGENT_A}');
             insert into public.attendant_availability (organization_id, user_id, is_available, schedule)
               select '${GOV_ORG}', '${GOV_AGENT_A}', true, jsonb_build_object('timezone', 'Etc/UTC', 'windows', jsonb_agg(jsonb_build_object('dow', d, 'start', '00:00', 'end', '23:59')))
                 from generate_series(0, 6) d on conflict (organization_id, user_id) do update set is_available = true, schedule = excluded.schedule;
             set local session_replication_role = origin;
             select set_config('request.jwt.claims','{"sub":"${GOV_AGENT_A}","role":"authenticated"}',true);
             set local role authenticated;
             select 'marcado=' || (${chamada(contato)} ->> 'contact_id'); rollback;`);
      expect(() => marca(CONTATO)).toThrow(/contacto_escondido/);
      expect(marca(id(94))).toContain(`marcado=${id(94)}`);
    });
    // An UPDATE or DELETE without a WHERE reads no row, so the rule for reading does not reach it.
    it.each([["alterar", "update public.contacts set tags = '{}'"], ["apagar", "delete from public.contacts"]])(
      "%s os contactos todos de uma vez não toca nos escondidos", (_ato, comando) => {
        const restam = (quem: string) => sql(`begin; set local session_replication_role = replica;
          update public.contacts set tags = '{fica}' where organization_id = '${GOV_ORG}';
          insert into public.contacts (id, organization_id, name, created_by_user_id, tags) values ('${id(93)}', '${GOV_ORG}', 'próprio', '${GOV_AGENT_A}', '{fica}');
          select set_config('request.jwt.claims','{"sub":"${quem}","role":"authenticated"}',true);
          set local role authenticated; ${comando}; reset role;
          select 'fica=' || string_agg(id::text, ',') from public.contacts where id in ('${CONTATO}', '${id(93)}') and tags = '{fica}'; rollback;`);
        expect(restam(GOV_AGENT_A)).toMatch(new RegExp(`fica=${CONTATO}$`, "m"));
        expect(restam(GOV_MANAGER)).not.toContain("fica=");
      });
    it("quem é convidado lê e responde na conversa, sem ver a ficha; depois de sair, já não", () => {
      const ve = (saiu: string) => sql(`begin; set local session_replication_role = replica;
        insert into public.conversation_participants (organization_id, conversation_id, user_id, left_at) values ('${GOV_ORG}', '${CONVERSA}', '${GOV_AGENT_A}', ${saiu});
        insert into public.messages (organization_id, conversation_id, contact_id, channel_session_id, direction, type, body, status)
          values ('${GOV_ORG}', '${CONVERSA}', '${CONTATO}', '${GOV_SESSION}', 'inbound', 'text', 'olá', 'received');
        select set_config('request.jwt.claims','{"sub":"${GOV_AGENT_A}","role":"authenticated"}',true);
        set local role authenticated;
        select 've=' || concat_ws('|', (select count(*) from public.conversations where id = '${CONVERSA}'),
          (select count(*) > 0 from public.messages where conversation_id = '${CONVERSA}'), (select count(*) from public.contacts where id = '${CONTATO}'),
          (select count(*) from public.voice_calls where contact_id = '${CONTATO}'));
        ${saiu === "null" ? `insert into public.messages (organization_id, conversation_id, contact_id, channel_session_id, direction, type, body, sent_via, sent_by_user_id)
          values ('${GOV_ORG}', '${CONVERSA}', '${CONTATO}', '${GOV_SESSION}', 'outbound', 'text', 'resposta', 'user', '${GOV_AGENT_A}');` : ""}
        rollback;`);
      expect(ve("null")).toContain("ve=1|t|0|0");
      expect(ve("now()")).toContain("ve=0|f|0|0");
    });
    it("o aviso de uma conexão continua à vista", () => expect(countAs(GOV_AGENT_A, aviso("channel_session"))).toBe(1));
    it.each(SO_UMA_LIGACAO)("uma linha ligada só por um lado fica escondida: %s", (tabela, linha) => {
      expect(countAs(GOV_AGENT_A, contar(tabela, "id", linha()))).toBe(0);
      expect(countAs(GOV_MANAGER, contar(tabela, "id", linha()))).toBe(1);
    });
    it("o responsável adicional vê o compromisso de um contacto que não vê", () => {
      expect(countAs(GOV_AGENT_A, contar("contacts", "id", OUTRO_CONTATO))).toBe(0);
      expect(countAs(GOV_AGENT_A, contar("calendar_appointments", "id", PARTILHADO))).toBe(1);
    });
    it("não cria negócio, conversa, tarefa nem compromisso sobre um contacto escondido", () => {
      expect(criaNegocio(CONTATO)).toBe(0);
      for (const comando of [
        `insert into public.conversations (organization_id, contact_id, channel_session_id, status)
           values ('${GOV_ORG}', '${CONTATO}', '${GOV_SESSION}', 'closed')`,
        `insert into public.crm_tasks (organization_id, contact_id, title, assigned_to)
           values ('${GOV_ORG}', '${CONTATO}', 'x', '${GOV_AGENT_A}')`,
        `insert into public.calendar_appointments (organization_id, owner_user_id, contact_id, title, starts_at, ends_at)
           values ('${GOV_ORG}', '${GOV_AGENT_A}', '${CONTATO}', 'x', now() + interval '20 day', now() + interval '481 hours')`,
      ]) {
        expect(writeCountAs(GOV_AGENT_A, comando)).toBe(0);
      }
    });
    it("nem escreve nada que aponte para ele: chamada, telefone, nota, demanda ou proposta (9856)", () => {
      for (const [comando, gestor] of [
        [`insert into public.voice_calls (organization_id, contact_id, peer_phone, direction, status)
            values ('${GOV_ORG}', '${CONTATO}', '+5511900009856', 'outbound', 'ended')`, 1],
        [`insert into public.contact_phones (organization_id, contact_id, phone_number, tipo)
            values ('${GOV_ORG}', '${CONTATO}', '+5511900009857', 'celular')`, 1],
        [`insert into public.conversation_notes (organization_id, conversation_id, body, created_by_user_id)
            values ('${GOV_ORG}', '${CONVERSA}', 'x', auth.uid())`, 1],
        [`insert into public.demandas (organization_id, contact_id) values ('${GOV_ORG}', '${CONTATO}')`, 1],
      ] as const) {
        expect(writeCountAs(GOV_AGENT_A, comando), comando).toBe(0);
        expect(writeCountAs(GOV_MANAGER, comando), comando).toBe(gestor);
      }
      // A proposal checks its contact first, and does not find one that is hidden.
      const proposta = `insert into public.crm_proposals (organization_id, contact_id, titulo) values ('${GOV_ORG}', '${CONTATO}', 'x')`;
      expect(() => writeCountAs(GOV_AGENT_A, proposta)).toThrow(/crm_proposal_contact_org_mismatch/);
      expect(writeCountAs(GOV_MANAGER, proposta)).toBe(1);
    });
    it("nem aponta para ele uma tarefa ou um compromisso que já é seu (9856)", () => {
      const [tarefa, compromisso] = ["00000000-0000-4000-8000-0000000985a1", "00000000-0000-4000-8000-0000000985a2"];
      sql(`insert into public.crm_tasks (id, organization_id, title, assigned_to) values ('${tarefa}', '${GOV_ORG}', 'minha', '${GOV_AGENT_A}');
        insert into public.calendar_appointments (id, organization_id, owner_user_id, title, starts_at, ends_at)
          values ('${compromisso}', '${GOV_ORG}', '${GOV_AGENT_A}', 'meu', now() + interval '30 day', now() + interval '721 hours');`);
      const muda = (tabela: string, id: string, o_que: string) => `update public.${tabela} set ${o_que} where id = '${id}'`;
      for (const [tabela, id, o_que] of [
        ["crm_tasks", tarefa, `contact_id = '${CONTATO}'`],
        ["crm_tasks", tarefa, `lead_id = '${LEAD}'`],
        ["calendar_appointments", compromisso, `contact_id = '${CONTATO}'`],
        ["calendar_appointments", compromisso, `conversation_id = '${CONVERSA}'`],
      ] as const) {
        expect(() => writeCountAs(GOV_AGENT_A, muda(tabela, id, o_que)), o_que).toThrow(/contacto_escondido|appointment_conversation_scope/);
      }
      expect(writeCountAs(GOV_AGENT_A, muda("crm_tasks", tarefa, "title = 'outra'"))).toBe(1);
      expect(writeCountAs(GOV_MANAGER, muda("crm_tasks", tarefa, `contact_id = '${CONTATO}'`))).toBe(1);
      // The task given to them on a contact they do not see is still theirs to finish.
      sql(`update public.crm_tasks set contact_id = '${CONTATO}' where id = '${tarefa}'`);
      expect(writeCountAs(GOV_AGENT_A, muda("crm_tasks", tarefa, "title = 'feita'"))).toBe(1);
    });
    it("mas cria sobre um contacto que vê, e o gestor sobre qualquer um", () => {
      expect(criaNegocio(null)).toBe(1);
      expect(criaNegocio(CONTATO, GOV_MANAGER)).toBe(1);
    });
  });

  // Owning a deal on a contact opens the contact, so the row is removed again.
  function criaNegocio(contato: string | null, quem = GOV_AGENT_A) {
    try {
      return writeCountAs(quem, `insert into public.crm_leads (organization_id, pipeline_id, stage_id, title, owner_user_id, contact_id)
        values ('${GOV_ORG}', '${GOV_PIPELINE}', '${GOV_STAGE}', 'novo 9847', '${quem}', ${contato ? `'${contato}'` : "null"})`);
    } finally {
      sql(`set session_replication_role = replica; delete from public.crm_leads where title = 'novo 9847';`);
    }
  }
});
