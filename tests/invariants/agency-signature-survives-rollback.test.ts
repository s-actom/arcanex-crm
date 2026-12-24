/**
 * Rollback of the app (`update.sh --to <older> --force`) reapplies an older baseline over a newer
 * database. The agency sign-up must survive it: one four-argument signature for the older app, the
 * region function for the newer one, outsiders refused by both.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import { GOV_ADMIN, GOV_ORG, lastLine, seedGov, sql } from "./gov-helpers";

const container = process.env.TEST_DB_CONTAINER!;
const apply = (script: string) => {
  const r = spawnSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres", "-q", "-f", "-"], {
    input: script, encoding: "utf8", maxBuffer: 1 << 28,
  });
  expect(r.status, "psql exit").toBe(0);
  return (r.stderr.match(/ERROR:.*/g) ?? []) as string[];
};
const NEW = readFileSync("supabase/baseline.sql", "utf8");
// Verbatim from the baseline before the region existed: what a rollback puts back.
const OLD = `create or replace function public.fn_agencia_criar_cliente(p_agencia uuid,p_chave uuid,p_nome text,p_slug text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid; v_recibo public.agencia_criacoes; v_pedido jsonb;
begin
 -- Mesma ordem de lock da hierarquia; habilitação, cota e criação se serializam.
 perform pg_advisory_xact_lock(739021,1);
 perform 1 from agencia_configuracoes where organization_id=p_agencia for update;
 if not exists(select 1 from auth.sessions where id=nullif(auth.jwt()->>'session_id','')::uuid
 and user_id=auth.uid() and (not_after is null or not_after>now())) then
 raise exception 'agencia_sessao_invalida' using errcode='42501'; end if;
 if not public.fn_agencia_pode_gerir(p_agencia) then raise exception 'agencia_acesso_negado' using errcode='42501'; end if;
 if p_chave is null or p_nome is null or length(btrim(p_nome)) not between 2 and 120
 or p_slug is null or length(p_slug) not between 2 and 40 or p_slug !~ '^[a-z0-9-]+$' then
 raise exception 'agencia_cadastro_invalido' using errcode='22023'; end if;
 if exists(select 1 from auth.mfa_factors where user_id=auth.uid() and status='verified')
 and coalesce(auth.jwt()->>'aal','aal1')<>'aal2' then raise exception 'mfa_required' using errcode='42501'; end if;
 v_pedido:=jsonb_build_object('display_name',btrim(p_nome),'slug',p_slug);
 select * into v_recibo from agencia_criacoes where organization_id=p_agencia and actor_user_id=auth.uid() and chave=p_chave;
 if found then
 if v_recibo.pedido<>v_pedido then raise exception 'agencia_chave_divergente' using errcode='PT409'; end if;
 return jsonb_build_object('id',v_recibo.cliente_id,'created',false);
 end if;
 -- Só a plataforma autoriza clientes inclusos no acordo comercial da agência.
 if public.fn_cobranca_ligada() and not (select clientes_inclusos from agencia_configuracoes where organization_id=p_agencia) then raise exception 'agencia_cobranca_exige_plataforma' using errcode='PT409'; end if;
 insert into organizations(display_name,legal_name,slug,status,settings,created_by)
 values(btrim(p_nome),btrim(p_nome),p_slug,'active','{}'::jsonb,null) returning id into v_id;
 -- Evita o trial do cadastro público: o acordo da agência já autorizou a inclusão.
 -- Ator real preservado antes de concluir a mesma transação.
 update organizations set created_by=auth.uid() where id=v_id;
 insert into agencia_clientes(organization_id,agencia_id) values(v_id,p_agencia);
 insert into agencia_criacoes values(p_agencia,auth.uid(),p_chave,v_pedido,v_id);
 return jsonb_build_object('id',v_id,'created',true);
end; $$;
revoke all on function public.fn_agencia_criar_cliente(uuid,uuid,text,text) from public,anon;
grant execute on function public.fn_agencia_criar_cliente(uuid,uuid,text,text) to authenticated;
`;
const OUTSIDER = "98330000-0000-4000-8000-0000000000aa";
const SESSION = "98330000-0000-4000-8000-000000000002";
const OUT_SESSION = "98330000-0000-4000-8000-000000000003";

const call = (fn: string, user: string, session: string, n: number, role = "authenticated") => `
  begin;
  update public.organizations set status = 'active' where id = '${GOV_ORG}';
  insert into public.platform_config (chave, valor) values ('MODULO_AGENCIAS', 'ligado') on conflict (chave) do update set valor = 'ligado';
  insert into public.agencia_configuracoes (organization_id, habilitada, limite_clientes) values ('${GOV_ORG}', true, 100)
    on conflict (organization_id) do update set habilitada = true, limite_clientes = 100;
  insert into auth.users (id, email) values ('${OUTSIDER}', 'out-9833@invariant.test') on conflict (id) do nothing;
  insert into auth.sessions (id, user_id) values ('${SESSION}', '${GOV_ADMIN}'), ('${OUT_SESSION}', '${OUTSIDER}') on conflict (id) do nothing;
  select set_config('request.jwt.claims', '{"sub":"${user}","session_id":"${session}","aal":"aal2"}', true);
  set local role ${role};
  select public.${fn}('${GOV_ORG}', gen_random_uuid(), 'Probe', 'probe-${n}'${fn.endsWith("regiao") ? `, '{"currency":"EUR"}'::jsonb` : ""}) ->> 'created';
  rollback;`;

let n = 0;
const both = (label: string, withRegion: boolean) => {
  const fns = ["fn_agencia_criar_cliente", ...(withRegion ? ["fn_agencia_criar_cliente_regiao"] : [])];
  for (const fn of fns) {
    expect(sql(call(fn, GOV_ADMIN, SESSION, ++n)), `${label} ${fn} owner`).toContain("true");
    expect(() => sql(call(fn, OUTSIDER, OUT_SESSION, ++n)), `${label} ${fn} outsider`).toThrow(/agencia_acesso_negado/);
    expect(() => sql(call(fn, OUTSIDER, OUT_SESSION, ++n, "anon")), `${label} ${fn} anon`).toThrow(/permission denied/);
  }
};
const signatures = () =>
  lastLine(sql(`select string_agg(proname || ':' || pronargs, ',' order by proname, pronargs) from pg_proc where proname like 'fn\\_agencia\\_criar\\_cliente%';`));
const EXPECTED = "fn_agencia_criar_cliente:4,fn_agencia_criar_cliente_regiao:5";

beforeAll(() => seedGov());

describe("rollback and upgrade", () => {
  it("both directions keep both calls working and outsiders refused", { timeout: 900_000 }, () => {
    both("new", true);
    expect(signatures()).toBe(EXPECTED);
    expect(apply(OLD)).toEqual([]);
    expect(signatures()).toBe(EXPECTED);
    both("old baseline over new", true);
    expect(apply(NEW)).toEqual([]);
    expect(signatures()).toBe(EXPECTED);
    both("upgraded again", true);
  });

  it("a company that existed before the update is never marked; re-runs change nothing", { timeout: 900_000 }, () => {
    apply(`drop trigger if exists trg_organization_region_chosen on public.organizations;
      alter table public.organizations drop column region_undecided;
      insert into public.organizations (slug, display_name, legal_name) values ('before-9833', 'B', 'B');`);
    const migrations = ["20261223120200_9828_delegated_creation_language", "20261223120300_9830_admin_creation_region", "20261223120400_9833_region_undecided", "20261223120500_9835_region_first_step"]
      .map((m) => readFileSync(`supabase/migrations/${m}.sql`, "utf8")).join("\n");
    expect(apply(migrations)).toEqual([]);
    apply(`insert into public.organizations (slug, display_name, legal_name) values ('after-9833', 'A', 'A');`);
    expect(apply(migrations)).toEqual([]);
    apply(NEW);
    expect(sql(`select string_agg(slug || '=' || region_undecided || '|' || timezone || '|' || currency, ',' order by slug)
      from public.organizations where slug in ('before-9833', 'after-9833');`)).toBe(
      "after-9833=true|America/Sao_Paulo|BRL,before-9833=false|America/Sao_Paulo|BRL",
    );
    expect(signatures()).toBe(EXPECTED);
    both("after migrations", true);
  });
});
