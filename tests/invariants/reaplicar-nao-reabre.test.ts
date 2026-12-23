/**
 * RE-APPLYING THE BASELINE NEVER PUTS A WEAKER FUNCTION BACK, NOT EVEN FOR ONE STATEMENT.
 *
 * `update.sh` re-applies the whole file statement by statement, and the file replays its history. An event trigger
 * probes after EVERY DDL command of the re-apply, as the people who must be refused: a viewer, and a member of
 * another organization. A deterministic sampler: there is no instant between two statements it does not see.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_CONV_AGENT_B, GOV_ORG, GOV_VIEWER, seedGov, sql } from "./gov-helpers";

const BASELINE = readFileSync(path.join(process.cwd(), "supabase", "baseline.sql"), "utf8");
const ORG_B = "a1000000-0000-4000-8000-0000000000b0";
const FORA = "a1000000-0000-4000-8000-0000000000b1";
const CONEXAO = "a1000000-0000-4000-8000-0000000000c1";

const conversa = `jsonb_populate_record(null::public.conversations, (select to_jsonb(c) from a1.conversa c))`;
const emitir = (org: string) => `select public.emit_event('a1.probe','contact',gen_random_uuid(),'{}','{}','${org}')`;
const janela = `'${GOV_ORG}','${GOV_AGENT_A}', now() - interval '1 day', now() + interval '10 days'`;

// [label, who, query that returns a row when the caller GOT something]
const SONDAS: [string, string, string][] = [
  ["viewer emite na própria", GOV_VIEWER, emitir(GOV_ORG)],
  ["viewer emite noutra", GOV_VIEWER, emitir(ORG_B)],
  ["viewer fn_log_event", GOV_VIEWER, `select public.fn_log_event('${GOV_ORG}','a1.probe','{}')`],
  ["outra empresa emite", FORA, emitir(GOV_ORG)],
  ["outra empresa comando", FORA, `select 1 where public.comando_da_conversa(${conversa}) is not null`],
  ["outra empresa automatico", FORA, `select 1 where public.automatico_da_conversa(${conversa}) is not null`],
  ["outra empresa ocupacao", FORA, `select 1 from public.fn_agenda_ocupacao_google_do_dono(${janela})`],
  ["outra empresa conexoes", FORA, `select 1 from public.fn_agenda_conexoes_google_do_dono('${GOV_ORG}','${GOV_AGENT_A}')`],
  [
    "viewer identifica a agenda",
    GOV_VIEWER,
    `select 1 from public.fn_agenda_ocupacao_google_do_dono(${janela}) o where to_jsonb(o)->>'connection_id' is not null`,
  ],
];

const linhas = [
  ...SONDAS,
  ["controlo", GOV_AGENT_A, emitir(GOV_ORG)] as [string, string, string],
]
  .map(([nome, quem, consulta]) => `('${nome}','${quem}',$q$${consulta}$q$)`)
  .join(",\n");

beforeAll(() => {
  seedGov();
  sql(`
    insert into auth.users (id, email) values ('${FORA}', 'fora-a1@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name) values ('${ORG_B}','inv-a1-b','Inv B','Inv B');
    insert into public.user_organizations (organization_id, user_id, role, accepted_at) values ('${ORG_B}','${FORA}','admin',now());
    insert into public.calendar_connections (id, organization_id, user_id, provider, account_email, status)
      values ('${CONEXAO}','${GOV_ORG}','${GOV_AGENT_A}','google_calendar','a1@invariant.test','healthy');
    insert into public.calendar_external_events
      (organization_id, connection_id, external_calendar_id, external_event_id, starts_at, ends_at)
      values ('${GOV_ORG}','${CONEXAO}','a1@invariant.test','a1-ev', now() + interval '1 day', now() + interval '25 hours');
    create schema a1;
    create table a1.conversa as select * from public.conversations where id = '${GOV_CONV_AGENT_B}';
    grant usage on schema a1 to authenticated;
    grant select on a1.conversa to authenticated;
    create table a1.visto (sonda text, comando text);
    create table a1.sondas (nome text, quem uuid, consulta text);
    insert into a1.sondas values ${linhas};
    create function a1.sondar() returns event_trigger language plpgsql as $f$
    declare
      s record;
      n integer;
      papel text := current_setting('role');
      claims text := current_setting('request.jwt.claims', true);
    begin
      insert into a1.visto
        select 'anon em ' || c.relname, tg_tag from pg_class c
         where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f')
           and (has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE')
                or has_table_privilege('anon', c.oid, 'DELETE,TRUNCATE'));
      for s in select * from a1.sondas loop
        n := 0;
        begin
          perform set_config('request.jwt.claims', json_build_object('sub', s.quem)::text, true);
          perform set_config('role', 'authenticated', true);
          execute s.consulta;
          get diagnostics n = row_count;
          raise exception using errcode = 'P0A01';  -- undo whatever the probe wrote
        exception when others then null;             -- refused, or the object is briefly missing
        end;
        perform set_config('role', papel, true);
        perform set_config('request.jwt.claims', coalesce(claims, ''), true);
        if n > 0 then insert into a1.visto values (s.nome, tg_tag); end if;
      end loop;
    end $f$;
    create event trigger a1_sondar on ddl_command_end execute function a1.sondar();
  `);
  sql(BASELINE);
  sql(`drop event trigger a1_sondar;`);
}, 600_000);

describe("reaplicar o baseline numa instalação em dia", () => {
  it("o instrumento viu a reaplicação: quem pode emitir emitiu, muitas vezes", () => {
    expect(Number(sql(`select count(*) from a1.visto where sonda = 'controlo';`))).toBeGreaterThan(500);
  });

  it("nenhuma sonda recusada passou, em nenhum instante", () => {
    expect(
      sql(`select coalesce(string_agg(sonda || ' x' || n, ', ' order by sonda), '') from
        (select sonda, count(*) n from a1.visto where sonda <> 'controlo' and sonda not like 'anon em %' group by sonda) t;`),
    ).toBe("");
  });

  it("o anónimo não ganha privilégio em nenhuma tabela ou vista, em nenhum instante", () => {
    expect(
      sql(`select coalesce(string_agg(sonda || ' x' || n || ' desde ' || comando, ', ' order by sonda), '') from
        (select sonda, count(*) n, min(comando) comando from a1.visto where sonda like 'anon em %' group by sonda) t;`),
    ).toBe("");
  });
});
