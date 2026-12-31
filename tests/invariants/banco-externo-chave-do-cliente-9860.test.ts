/**
 * 9860: the customer column of an external database holds a phone, with an optional country.
 * Measures the installed database and the update of one that holds an e-mail column.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { GOV_ADMIN, GOV_ORG, countAs, indexExists, seedGov, sql } from "./gov-helpers";

const container = process.env.TEST_DB_CONTAINER;
if (!container) throw new Error("TEST_DB_CONTAINER is not set; run through `pnpm test:db`.");

const aplicar = (arquivo: string) =>
  execFileSync(
    "docker",
    ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-1", "-f", "-"],
    { input: readFileSync(arquivo), stdio: "pipe" },
  );

const MIGRATION = "supabase/migrations/20261228120000_9860_customer_key_phone_and_country.sql";

const inserir = (label: string, coluna: string, tipo: string, pais?: string) =>
  sql(`insert into public.external_db_connections
    (organization_id, label, host, database_name, username, password_encrypted, password_iv, password_tag,
     customer_key_column, customer_key_kind${pais ? ", customer_key_country" : ""})
    values ('${GOV_ORG}', '${label}', 'banco.exemplo.invalid', 'd', 'u', '\\x01', '\\x02', '\\x03',
     '${coluna}', '${tipo}'${pais ? `, '${pais}'` : ""});`);

const chaves = () =>
  sql(`select label || ':' || coalesce(customer_key_column, '-') || ':' || coalesce(customer_key_kind, '-')
    from public.external_db_connections where label like '9860%' order by 1;`).trim().split("\n");

const pisosDePapel = () =>
  sql(`select count(*) from pg_policy
    where polrelid = 'public.external_db_connections'::regclass and polname like 'papel\\_minimo\\_%';`).trim();

const sessaoEscreve = () =>
  sql(`select has_table_privilege('authenticated', 'public.external_db_connections', 'insert, update, delete');`).trim();

describe("9860: only the server writes the connections", () => {
  const como = (papel: "authenticated" | "service_role", dml: string) =>
    sql(`begin;
      set local role ${papel};
      select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","role":"${papel}"}', true);
      ${dml};
      rollback;`);
  const comandos = [
    ...["sources = '[]'::jsonb", "receitas = '[]'::jsonb", "host = 'outro.exemplo.invalid'"].map(
      (campo) => `update public.external_db_connections set ${campo} where label = '9860 escrita'`,
    ),
    "delete from public.external_db_connections where label = '9860 escrita'",
    `insert into public.external_db_connections
      (organization_id, label, host, database_name, username, password_encrypted, password_iv, password_tag)
      values ('${GOV_ORG}', '9860 nova', 'h', 'd', 'u', '\\x01', '\\x02', '\\x03')`,
  ];

  it("an admin session writes nothing; the server does; the safe view still reads", () => {
    seedGov();
    sql("delete from public.external_db_connections where label like '9860%';");
    inserir("9860 escrita", "tel", "phone");
    for (const c of comandos) {
      expect(() => como("authenticated", c)).toThrow(/permission denied/);
      expect(() => como("service_role", c)).not.toThrow();
    }
    expect(
      countAs(GOV_ADMIN, "select count(host) from public.external_db_connections_safe where label = '9860 escrita';"),
    ).toBe(1);
  });

  it("the last inbound message has its own index", () => {
    expect(sql("select indexdef from pg_indexes where indexname = 'idx_messages_ultima_recebida';")).toMatch(
      /\(organization_id, conversation_id, created_at DESC, id DESC\) WHERE \(direction = 'inbound'::text\)/,
    );
  });
});

describe("9860", () => {
  it("accepts a phone with a country and refuses e-mail and a malformed country", () => {
    seedGov();
    inserir("9860 ok", "tel", "phone", "PT");
    expect(() => inserir("9860 email", "mail", "email")).toThrow();
    expect(() => inserir("9860 country", "tel", "phone", "pt")).toThrow();
  });

  it("the session and the server read the country, anon does not", () => {
    const pode = (papel: string, tabela: string) =>
      sql(`select has_column_privilege('${papel}', 'public.${tabela}', 'customer_key_country', 'select');`).trim();
    const vista = "external_db_connections_safe";
    expect([pode("authenticated", vista), pode("service_role", vista), pode("anon", vista)]).toEqual(["t", "t", "f"]);
    expect(pode("authenticated", "external_db_connections")).toBe("t");
  });

  it.each([
    ["the migration", MIGRATION],
    ["the whole baseline", "supabase/baseline.sql"],
  ])("updating with %s keeps phone columns, releases e-mail ones and can run again", (_nome, arquivo) => {
    seedGov();
    sql(`delete from public.external_db_connections where label like '9860%';
      drop view public.external_db_connections_safe;
      alter table public.external_db_connections
        drop column customer_key_country,
        drop constraint external_db_connections_customer_key_kind_conhecido;
      alter table public.external_db_connections
        add constraint external_db_connections_customer_key_kind_conhecido
        check (customer_key_kind is null or customer_key_kind in ('phone', 'email'));
      grant insert, update, delete on public.external_db_connections to authenticated;
      drop index if exists public.idx_messages_ultima_recebida;
      drop index if exists public.idx_messages_lid_comprovado;
      drop index if exists public.idx_messages_numero_com_lid_comprovado;
      comment on column public.external_db_connections.customer_key_column is null;
      comment on column public.external_db_connections.customer_key_kind is null;`);
    sql("select public.fn_definir_papel_minimo('external_db_connections', 'agent', 'agent', 'agent');");
    expect(pisosDePapel()).toBe("3");
    inserir("9860 email", "mail", "email");
    inserir("9860 phone", "tel", "phone");

    aplicar(arquivo);
    aplicar(arquivo);

    expect(chaves()).toEqual(["9860 email:-:-", "9860 phone:tel:phone"]);
    expect(pisosDePapel()).toBe("0");
    expect(() => inserir("9860 again", "mail", "email")).toThrow();
    expect(sessaoEscreve()).toBe("f");
    expect(indexExists("idx_messages_ultima_recebida")).toBe(true);
    expect(indexExists("idx_messages_lid_comprovado")).toBe(true);
    expect(indexExists("idx_messages_numero_com_lid_comprovado")).toBe(true);
    expect(
      sql(`select count(col_description('public.external_db_connections'::regclass, attnum)) from pg_attribute
        where attrelid = 'public.external_db_connections'::regclass and attname in ('customer_key_column', 'customer_key_kind');`).trim(),
    ).toBe("2");
  }, 600_000);
});

describe("customer filter against real PostgreSQL column types", () => {
  /** Parameters go as the driver sends them: text whose type the server infers from the column. */
  const casa = (tipo: string, valor: string) =>
    sql(`
      begin;
      create temp table chave_tipo (telefone ${tipo}) on commit drop;
      insert into chave_tipo values ('34912345678');
      prepare chave_q as select count(*) from chave_tipo where telefone in ($1, $2);
      execute chave_q('${valor}', '${valor}');
      rollback;
      deallocate chave_q;
    `);

  it("a numeric column reads `+digits` as the digits; a text column does not", () => {
    expect(casa("bigint", "+34912345678")).toMatch(/^1$/m);
    expect(casa("numeric", "+34912345678")).toMatch(/^1$/m);
    expect(casa("text", "+34912345678")).toMatch(/^0$/m);
  });
});
