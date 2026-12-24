/**
 * 9849 — THE PERSON RECORD BEHIND A HIDDEN CONTACT. It copies name and e-mail, and `contacts.person_id` points at it,
 * so the rule derived from the schema does not reach it.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { countAs, GOV_AGENT_A, GOV_AGENT_B, GOV_MANAGER, GOV_ORG, GOV_PIPELINE, GOV_STAGE, seedGov, sql, writeCountAs } from "./gov-helpers";

const id = (n: number) => `98490000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const [ESCONDIDA, MISTA, SEM_CONTACTO, DA_IMPORTACAO, DELE, MEU, FUNDIDO, OUTRO_DELE, DA_FICHA, EMPRESA, OUTRA, LOTE] =
  [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(id) as [string, string, string, string, string, string, string, string, string, string, string, string];

const contacto = (i: string, pessoa: string | null, dono: string, extra = "") => `
  insert into public.contacts (id, organization_id, name, person_id, created_by_user_id${extra ? ", is_merged_into" : ""})
    values ('${i}', '${GOV_ORG}', 'c', ${pessoa ? `'${pessoa}'` : "null"}, ${dono}${extra ? `, '${extra}'` : ""});`;

beforeAll(() => {
  seedGov();
  sql(`
    set session_replication_role = replica;
    insert into public.companies (id, organization_id, legal_name) values ('${EMPRESA}', '${GOV_ORG}', 'E'), ('${OUTRA}', '${GOV_ORG}', 'O');
    ${[ESCONDIDA, MISTA, SEM_CONTACTO, DA_IMPORTACAO, DA_FICHA].map((p) => `
    insert into public.people (id, organization_id, full_name, email) values ('${p}', '${GOV_ORG}', 'p', '${p.slice(-2)}@x.test');`).join("")}
    insert into public.company_people (organization_id, company_id, person_id, job_title)
      values ('${GOV_ORG}', '${EMPRESA}', '${ESCONDIDA}', 'diretor'), ('${GOV_ORG}', '${EMPRESA}', '${SEM_CONTACTO}', 'x');
    -- Created from the company page: the colleague owns it through who created it.
    ${contacto(DELE, ESCONDIDA, `'${GOV_AGENT_B}'`)}
    ${contacto(OUTRO_DELE, MISTA, `'${GOV_AGENT_B}'`)}
    ${contacto(MEU, MISTA, `'${GOV_AGENT_A}'`)}
    ${contacto(FUNDIDO, ESCONDIDA, "null", DELE)}
    -- Created by an import run by the colleague.
    ${contacto(id(13), DA_IMPORTACAO, `'${GOV_AGENT_B}'`)}
    insert into public.crm_leads (organization_id, pipeline_id, stage_id, title, owner_user_id, contact_id)
      values ('${GOV_ORG}', '${GOV_PIPELINE}', '${GOV_STAGE}', 'b', '${GOV_AGENT_B}', '${DELE}');
    insert into public.import_batches (id, organization_id, filename, created_by) values ('${LOTE}', '${GOV_ORG}', 'f.csv', '${GOV_AGENT_B}');
    insert into public.import_rows (organization_id, batch_id, row_number, person_id) values ('${GOV_ORG}', '${LOTE}', 1, '${ESCONDIDA}');
  `);
});

const opcao = (ligada: boolean) =>
  sql(`update public.organizations set settings = coalesce(settings, '{}'::jsonb)
         || '{"visibility_mode":"own","crm":{"esconder_contatos_de_outros_vendedores":${ligada}}}'::jsonb where id = '${GOV_ORG}';`);

const pessoas = `select count(*) from public.people where organization_id = '${GOV_ORG}' and id::text like '98490000%';`;
const ve = (tabela: string, coluna: string, valor: string) => `select count(*) from public.${tabela} where ${coluna} = '${valor}';`;
const LEITURAS = [["people", "id"], ["company_people", "person_id"], ["import_rows", "person_id"]] as const;

/** Refused by the policy (0 rows) or by the same-organization trigger, which reads under the caller's rules. */
function grava(quem: string, dml: string): number {
  try {
    return writeCountAs(quem, dml);
  } catch (erro) {
    if (/person_id(: pessoa)? inexistente/.test(String((erro as { stderr?: string }).stderr))) return 0;
    throw erro;
  }
}

describe("opção desligada: como hoje", () => {
  beforeAll(() => opcao(false));
  it.each(LEITURAS)("o vendedor lê %s", (tabela, coluna) => expect(countAs(GOV_AGENT_A, ve(tabela, coluna, ESCONDIDA))).toBe(1));
  it("e a lista conta todas", () => expect(countAs(GOV_AGENT_A, pessoas)).toBe(5));
});

describe("opção ligada", () => {
  beforeAll(() => opcao(true));

  it.each(LEITURAS)("o vendedor não lê %s da pessoa escondida; o gestor e o dono do contacto leem", (tabela, coluna) => {
    expect(countAs(GOV_AGENT_A, ve(tabela, coluna, ESCONDIDA))).toBe(0);
    expect(countAs(GOV_MANAGER, ve(tabela, coluna, ESCONDIDA))).toBe(1);
    expect(countAs(GOV_AGENT_B, ve(tabela, coluna, ESCONDIDA))).toBe(1);
  });
  it("a que veio da importação também se esconde", () => expect(countAs(GOV_AGENT_A, ve("people", "id", DA_IMPORTACAO))).toBe(0));
  it("os totais: mista, sem contacto e da ficha ficam", () => {
    expect(countAs(GOV_AGENT_A, pessoas)).toBe(3);
    expect(countAs(GOV_MANAGER, pessoas)).toBe(5);
    expect(countAs(GOV_AGENT_A, `select count(*) from public.companies where id = '${EMPRESA}';`)).toBe(1);
  });
  it("não altera nem apaga", () => {
    for (const [tabela, coluna] of [["people", "id"], ["company_people", "person_id"]] as const) {
      expect(writeCountAs(GOV_AGENT_A, `update public.${tabela} set organization_id = organization_id where ${coluna} = '${ESCONDIDA}'`)).toBe(0);
      expect(writeCountAs(GOV_AGENT_A, `delete from public.${tabela} where ${coluna} = '${ESCONDIDA}'`)).toBe(0);
    }
  });
  it("não a abre ligando-lhe um contacto seu, ao criar nem ao alterar", () => {
    expect(grava(GOV_AGENT_A, `insert into public.contacts (organization_id, name, person_id, created_by_user_id)
      values ('${GOV_ORG}', 'desvio', '${ESCONDIDA}', '${GOV_AGENT_A}')`)).toBe(0);
    expect(grava(GOV_AGENT_A, `update public.contacts set person_id = '${ESCONDIDA}' where id = '${MEU}'`)).toBe(0);
    expect(countAs(GOV_AGENT_A, ve("people", "id", ESCONDIDA))).toBe(0);
  });
  it("nem ligando-a a uma empresa, ao criar nem ao alterar", () => {
    expect(grava(GOV_AGENT_A, `insert into public.company_people (organization_id, company_id, person_id)
      values ('${GOV_ORG}', '${OUTRA}', '${ESCONDIDA}')`)).toBe(0);
    expect(grava(GOV_AGENT_A, `update public.company_people set person_id = '${ESCONDIDA}' where person_id = '${SEM_CONTACTO}'`)).toBe(0);
  });
  // The policy alone, without the trigger that happens to read `people` first.
  it("a política recusa a ligação mesmo sem o gatilho", () => {
    sql(`alter table public.contacts disable trigger trg_contacts_person_same_org;
         alter table public.company_people disable trigger trg_company_people_same_org;`);
    try {
      expect(writeCountAs(GOV_AGENT_A, `update public.contacts set person_id = '${ESCONDIDA}' where id = '${MEU}'`)).toBe(0);
      expect(writeCountAs(GOV_AGENT_A, `insert into public.company_people (organization_id, company_id, person_id)
        values ('${GOV_ORG}', '${OUTRA}', '${ESCONDIDA}')`)).toBe(0);
      expect(writeCountAs(GOV_AGENT_A, `insert into public.contacts (organization_id, name, person_id, created_by_user_id)
        values ('${GOV_ORG}', 'desvio', '${ESCONDIDA}', '${GOV_AGENT_A}')`)).toBe(0);
      expect(writeCountAs(GOV_AGENT_A, `update public.company_people set person_id = '${ESCONDIDA}' where person_id = '${SEM_CONTACTO}'`)).toBe(0);
    } finally {
      sql(`alter table public.contacts enable trigger trg_contacts_person_same_org;
           alter table public.company_people enable trigger trg_company_people_same_org;`);
    }
  });
  it("continua a ligar quem vê, e a criar pessoa e contacto de raiz", () => {
    expect(grava(GOV_AGENT_A, `insert into public.contacts (organization_id, name, person_id, created_by_user_id)
      values ('${GOV_ORG}', 'outro meu', '${MISTA}', '${GOV_AGENT_A}')`)).toBe(1);
    expect(grava(GOV_AGENT_A, `update public.contacts set person_id = '${SEM_CONTACTO}' where id = '${MEU}'`)).toBe(1);
    expect(grava(GOV_AGENT_A, `insert into public.people (organization_id, full_name) values ('${GOV_ORG}', 'nova 9849')`)).toBe(1);
  });
  // The import of a company spreadsheet runs under the seller's session.
  it("a importação de um vendedor restrito sobre o que é dele não é travada", () => {
    const saida = sql(`begin;
      select set_config('request.jwt.claims','{"sub":"${GOV_AGENT_A}","role":"authenticated"}',true);
      set local role authenticated;
      insert into public.import_batches (id, organization_id, filename, created_by) values ('${id(20)}', '${GOV_ORG}', 'a.csv', '${GOV_AGENT_A}');
      insert into public.import_rows (id, organization_id, batch_id, row_number) values ('${id(21)}', '${GOV_ORG}', '${id(20)}', 1);
      insert into public.people (id, organization_id, full_name) values ('${id(22)}', '${GOV_ORG}', 'importada');
      insert into public.company_people (organization_id, company_id, person_id) values ('${GOV_ORG}', '${EMPRESA}', '${id(22)}');
      insert into public.contacts (id, organization_id, name, person_id, created_by_user_id)
        values ('${id(23)}', '${GOV_ORG}', 'importado', '${id(22)}', '${GOV_AGENT_A}');
      with w as (update public.import_rows set status = 'success', person_id = '${id(22)}', contact_id = '${id(23)}'
                  where id = '${id(21)}' returning 1) select 'n=' || count(*) from w;
      rollback;`);
    expect(saida).toContain("n=1");
  });
  it("o servidor grava sem ser travado", () => {
    expect(sql(`begin; set local role service_role;
      with w as (insert into public.contacts (organization_id, name, person_id) values ('${GOV_ORG}', 's', '${ESCONDIDA}') returning 1)
      select 'n=' || count(*) from w; rollback;`)).toContain("n=1");
  });
});

/** Refused rows point at nobody, so only the batch says whose they are. */
describe("linhas recusadas de uma importação", () => {
  const [DO_B, DO_A] = [id(30), id(31)];
  const ESTADOS = ["conflict", "failed", "conflict"];
  const linhas = (lote: string) => ve("import_rows", "batch_id", lote);
  beforeAll(() => {
    sql(`set session_replication_role = replica;
      insert into public.import_batches (id, organization_id, filename, created_by) values
        ('${DO_B}', '${GOV_ORG}', 'cliente.csv', '${GOV_AGENT_B}'), ('${DO_A}', '${GOV_ORG}', 'meu.csv', '${GOV_AGENT_A}');
      ${[DO_B, DO_A].flatMap((lote) => ESTADOS.map((estado, n) => `
      insert into public.import_rows (organization_id, batch_id, row_number, status, raw_data, error)
        values ('${GOV_ORG}', '${lote}', ${n + 1}, '${estado}', '{"nome":"x","telefone":"+5511900009849"}', 'repetida');`)).join("")}`);
  });
  it("com a opção ligada o vendedor só lê os seus lotes e linhas", () => {
    opcao(true);
    expect([countAs(GOV_AGENT_A, linhas(DO_B)), countAs(GOV_AGENT_A, ve("import_batches", "id", DO_B))]).toEqual([0, 0]);
    expect([countAs(GOV_AGENT_A, linhas(DO_A)), countAs(GOV_AGENT_A, ve("import_batches", "id", DO_A))]).toEqual([3, 1]);
    expect([countAs(GOV_MANAGER, linhas(DO_B)), countAs(GOV_MANAGER, ve("import_batches", "id", DO_B))]).toEqual([3, 1]);
  });
  it("com a opção desligada lê como hoje", () => {
    opcao(false);
    expect([countAs(GOV_AGENT_A, linhas(DO_B)), countAs(GOV_AGENT_A, ve("import_batches", "id", DO_B))]).toEqual([3, 1]);
  });
});

/** A merge takes leads and conversations with it, which used to leave the duplicate with no owner and in sight. */
describe("contacto fundido segue o principal", () => {
  const [MEIO, PONTA, DE_UM_MEU] = [id(32), id(33), id(34)];
  beforeAll(() => {
    sql(`set session_replication_role = replica;
      ${contacto(MEIO, null, "null", DELE)}
      ${contacto(PONTA, null, "null", MEIO)}
      ${contacto(DE_UM_MEU, null, "null", MEU)}`);
    opcao(true);
  });
  it.each([["direto", MEIO], ["em cadeia", PONTA]])("fica escondido: %s", (_, linha) => {
    expect(countAs(GOV_AGENT_A, ve("contacts", "id", linha))).toBe(0);
    expect(countAs(GOV_AGENT_B, ve("contacts", "id", linha))).toBe(1);
    expect(countAs(GOV_MANAGER, ve("contacts", "id", linha))).toBe(1);
  });
  it("o fundido num contacto que vê continua à vista", () =>
    expect(countAs(GOV_AGENT_A, ve("contacts", "id", DE_UM_MEU))).toBe(1));
  it("desfeita a fusão, volta à vista", () => {
    sql(`set session_replication_role = replica; update public.contacts set is_merged_into = null where id = '${MEIO}';`);
    expect(countAs(GOV_AGENT_A, ve("contacts", "id", MEIO))).toBe(1);
    expect(countAs(GOV_AGENT_A, ve("contacts", "id", PONTA))).toBe(1);
  });
});
