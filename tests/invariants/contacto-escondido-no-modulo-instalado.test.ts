/**
 * 9847 — THE RULE OF 9845 FOLLOWS WHAT IS BORN AFTER INSTALL. A module creates tables and keys at run time; the
 * policies have to be written when the keys already exist.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_AGENT_B, GOV_MANAGER, GOV_ORG, countAs, seedGov, sql } from "./gov-helpers";

const id = (n: number) => `98470000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [CONTATO, CONTA, VENDA, LANCAMENTO, ADMIN] = [id(1), id(2), id(3), id(4), id(5)] as const;

const POLITICAS = `select coalesce(string_agg(tablename || ' ' || policyname || ' ' || concat_ws(' / ', qual, with_check), chr(10) order by tablename, policyname), '')
  from pg_policies where policyname like 'contacto\\_escondido\\_%';`;
/** What applying the rule again would add or change. Empty: the policies are those the schema of now asks for. */
const atrasadas = () => {
  const antes = new Set(sql(POLITICAS).split("\n"));
  const depois = sql(`begin; select public.fn_aplicar_contacto_escondido(); ${POLITICAS} rollback;`).split("\n");
  return depois.filter((l) => l.includes("contacto_escondido_") && !antes.has(l)).map((l) => l.split(" ").slice(0, 2).join(" "));
};

const provisionadoras = () =>
  sql(`select proname from pg_proc where pronamespace = 'public'::regnamespace and proname like 'fn\\_%\\_provisionar'
        order by 1;`).split("\n").filter((l) => l.startsWith("fn_"));

beforeAll(() => seedGov());

describe("o módulo financeiro", () => {
  it("uma instalação que falha a meio não deixa nada", () => {
    const antes = sql(POLITICAS);
    expect(() => sql(`begin; select public.fn_financeiro_provisionar(); select 1/0; commit;`)).toThrow();
    expect(sql(`select to_regclass('public.sales') is null;`).trim()).toBe("t");
    expect(sql(POLITICAS)).toBe(antes);
  });

  it("instalado, o vendedor não vê o lançamento da venda de um contacto escondido", () => {
    sql(`select public.fn_financeiro_provisionar();`);
    sql(`
      set session_replication_role = replica;
      update public.organizations set settings = settings
        || '{"visibility_mode":"own","crm":{"esconder_contatos_de_outros_vendedores":true}}'::jsonb where id = '${GOV_ORG}';
      insert into public.contacts (id, organization_id, name, created_by_user_id)
        values ('${CONTATO}', '${GOV_ORG}', 'Do B', '${GOV_AGENT_B}');
      insert into public.financial_accounts (id, organization_id, name) values ('${CONTA}', '${GOV_ORG}', 'Caixa');
      insert into public.sales (id, organization_id, number, contact_id) values ('${VENDA}', '${GOV_ORG}', 1, '${CONTATO}');
      insert into public.financial_entries (id, organization_id, account_id, sale_id, direction, amount_cents, description)
        values ('${LANCAMENTO}', '${GOV_ORG}', '${CONTA}', '${VENDA}', 'in', 100, 'venda');
    `);
    const le = `select count(*) from public.financial_entries where id = '${LANCAMENTO}';`;
    expect(countAs(GOV_MANAGER, le)).toBe(1);
    expect(countAs(GOV_AGENT_A, le)).toBe(0);
    expect(atrasadas()).toEqual([]);
  });

  it("e não fecha a conta de um contacto escondido; o gestor sim", () => {
    const fecha = (quem: string) => sql(`begin; select set_config('request.jwt.claims','{"sub":"${quem}","role":"authenticated"}',true);
      set local role authenticated; select public.fn_finalizar_comanda('${GOV_ORG}', '${VENDA}', gen_random_uuid(), 0); rollback;`);
    expect(() => fecha(GOV_AGENT_A)).toThrow(/comanda_nao_encontrada/);
    // The manager gets past the sale and is stopped by the payment method that does not exist.
    expect(() => fecha(GOV_MANAGER)).toThrow(/forma_de_pagamento_invalida/);
  });

  it("instalado duas vezes, fica igual", () => {
    const antes = sql(POLITICAS);
    sql(`select public.fn_financeiro_provisionar();`);
    expect(sql(POLITICAS)).toBe(antes);
  });
});

describe("os outros módulos", () => {
  it("há provisionadoras a medir", () => expect(provisionadoras().length).toBeGreaterThanOrEqual(10));

  it("depois de cada provisionadora a regra está em dia", () => {
    const atraso: string[] = [];
    for (const nome of provisionadoras()) {
      sql(`select public.${nome}();`);
      atraso.push(...atrasadas().map((p) => `${nome}: ${p}`));
    }
    expect(atraso).toEqual([]);
  }, 120_000); // installs the ten modules and applies the rule again after each: 49 s on a busy machine
});

/** A module of the future that creates its key after protecting: the two runners apply the rule at their end. */
describe("uma chave criada depois da proteção", () => {
  beforeAll(() => {
    sql(`
      create or replace function public.fn_sonda_provisionar() returns void language plpgsql as $f$
      begin
        create table if not exists public.sonda_9847 (organization_id uuid not null references public.organizations(id), pai uuid);
        alter table public.sonda_9847 enable row level security;
        grant select on public.sonda_9847 to authenticated;
        perform public.fn_proteger_modulo_provisionado();
        alter table public.sonda_9847 drop constraint if exists sonda_9847_pai,
          add constraint sonda_9847_pai foreign key (pai) references public.contacts(id);
      end $f$;
      insert into auth.users (id, email) values ('${ADMIN}', 'a@invariant.test') on conflict do nothing;
      insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason)
        values ('${ADMIN}', '${ADMIN}', 'full', false, 'teste') on conflict do nothing;`);
  });
  const limpar = () => sql(`drop table if exists public.sonda_9847; delete from public.modulos_instalados where modulo = 'sonda';`);

  it("instalar pela porta de módulos", () => {
    sql(`select public.fn_modulo_instalar('${ADMIN}', gen_random_uuid(), 'sonda');`);
    try { expect(atrasadas()).toEqual([]); expect(sql(POLITICAS)).toContain("sonda_9847"); } finally { limpar(); }
  });

  it("installing applies the rule once, and leaves the setting as it found it (9852)", () => {
    const calls = `select 'calls ' || calls from pg_stat_xact_user_functions where funcname = 'fn_repor_politica';`;
    const out = sql(`set track_functions = 'all'; begin;
      select public.fn_modulo_instalar('${ADMIN}', gen_random_uuid(), 'sonda'); ${calls}
      select 'setting [' || current_setting('arcanex.adiar_regra_do_contacto', true) || ']';
      select public.fn_aplicar_contacto_escondido(); ${calls} rollback;`);
    const [installed, applied] = [...out.matchAll(/calls (\d+)/g)].map((m) => Number(m[1]));
    expect(installed).toBeGreaterThan(0);
    expect(applied).toBe(2 * installed!);
    expect(out).toContain("setting []");
  });

  it("reaplicar na atualização", () => {
    sql(`insert into public.modulos_instalados (modulo) values ('sonda');
         select public.fn_reaplicar_modulos_instalados();`);
    try { expect(atrasadas()).toEqual([]); expect(sql(POLITICAS)).toContain("sonda_9847"); } finally { limpar(); }
  });
});
