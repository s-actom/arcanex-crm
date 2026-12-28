-- manifest: **Organizations created by the platform admin or by an agency get the time zone, currency and country the route sends** (inferred like sign-up, or chosen by the admin), instead of the column defaults. Unknown values are refused; existing organizations are not changed. Idempotent, mirrored in the baseline appendix.
-- Only for the two creation functions below, on the organization they have just inserted.
-- An absent or empty key keeps the column default; the values are the ones the routes accept.
create or replace function public.fn_apply_new_organization_region(p_org uuid, p_region jsonb)
returns void language plpgsql set search_path = public, pg_temp as $$
declare
  v_timezone text := nullif(p_region->>'timezone', '');
  v_currency text := nullif(p_region->>'currency', '');
  v_country text := nullif(p_region->>'country', '');
begin
  if (v_timezone is not null and not exists (select 1 from pg_timezone_names where name = v_timezone))
    or v_currency not in ('AOA', 'BRL', 'EUR', 'MXN', 'PEN', 'USD')
    or v_country not in ('BR', 'PT', 'XX') then
    raise exception 'regiao_invalida' using errcode = '22023';
  end if;
  update public.organizations set
    timezone = coalesce(v_timezone, timezone),
    currency = coalesce(v_currency, currency),
    country = coalesce(v_country, country)
  where id = p_org and coalesce(v_timezone, v_currency, v_country) is not null;
end $$;
revoke all on function public.fn_apply_new_organization_region(uuid,jsonb) from public,anon,authenticated;
create or replace function public.fn_platform_create_tenant_with_owner(
  p_actor uuid, p_key uuid, p_request jsonb, p_hash text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  prior public.idempotency_keys%rowtype;
  org public.organizations%rowtype;
  result jsonb;
  dono_e_outra_pessoa boolean;
  v_plano_id uuid;
  v_trial_dias integer;
begin
  if not exists (select 1 from public.platform_admins where user_id = p_actor
    and revoked_at is null and scope = 'full') then
    raise exception 'platform_admin_required' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_actor::text || ':' || p_key::text, 0));
  select * into prior from public.idempotency_keys
    where key = p_key::text and endpoint = '/api/v1/admin/tenants:' || p_actor::text
      and expires_at > now() and tenant_creation_trusted;
  if found then
    if prior.request_hash <> decode(p_hash, 'hex') then
      raise exception 'idempotency_conflict' using errcode = '22023';
    end if;
    if prior.response_body->>'id' is distinct from prior.organization_id::text
      or not exists (select 1 from public.organizations where id = prior.organization_id and created_by = p_actor) then
      raise exception 'idempotency_provenance_invalid' using errcode = '22023';
    end if;
    return prior.response_body || jsonb_build_object('created', false);
  end if;

  v_plano_id := nullif(p_request->>'plano_id', '')::uuid;
  if v_plano_id is not null then
    if not public.fn_cobranca_ligada() then
      raise exception 'cobranca_desligada' using errcode = '22023';
    end if;
    select p.trial_dias into v_trial_dias
      from public.cobranca_planos p
     where p.id = v_plano_id and p.arquivado_em is null;
    if not found then
      raise exception 'plano_invalido' using errcode = '22023';
    end if;
  end if;

  -- The pipeline is seeded on insert, so the language has to be in this statement.
  if nullif(p_request->>'locale', '') is not null
    and p_request->>'locale' not in ('en', 'pt-BR', 'pt-PT', 'es', 'fr') then
    raise exception 'idioma_invalido' using errcode = '22023';
  end if;

  dono_e_outra_pessoa := lower(p_request->>'owner_email') is distinct from
    (select lower(email) from auth.users where id = p_actor);

  insert into public.organizations(display_name, slug, legal_name, cnpj, status, settings, created_by, locale)
    values (p_request->>'display_name', p_request->>'slug', coalesce(nullif(p_request->>'legal_name', ''), p_request->>'display_name'),
      p_request->>'cnpj', 'active',
      case when p_request ? 'plan' then jsonb_build_object('plan', p_request->>'plan') else '{}'::jsonb end,
      p_actor,
      coalesce(nullif(p_request->>'locale', ''), 'en'))
    returning * into org;
  -- 9830: what sign-up stores besides the language.
  perform public.fn_apply_new_organization_region(org.id, p_request);
  insert into public.user_organizations(organization_id, user_id, role, accepted_at, interface_settings, provisional_until_handover)
    values (org.id, p_actor, 'admin', now(),
      case when dono_e_outra_pessoa
        then '{"preset":"completa"}'::jsonb
        else coalesce(p_request->'owner_interface_settings', '{"preset":"completa"}'::jsonb) end,
      dono_e_outra_pessoa);

  if v_plano_id is not null then
    insert into public.cobranca_assinaturas
      (organization_id, plano_id, estado, trial_ate, pagamento_inicial_pendente)
    values (org.id, v_plano_id,
      'trial',
      now() + make_interval(days => v_trial_dias), v_trial_dias = 0);
    if v_trial_dias = 0 then
      perform public.fn_suspender_organizacao(org.id, 'cobranca', 'Aguardando o primeiro pagamento', null);
    end if;
  end if;

  result := jsonb_build_object('id', org.id, 'slug', org.slug, 'display_name', org.display_name,
    'invite_id', gen_random_uuid(), 'issued_at', floor(extract(epoch from now()))::bigint);
  insert into public.idempotency_keys(organization_id, key, endpoint, request_hash, status_code, response_body, tenant_creation_trusted)
    values (org.id, p_key::text, '/api/v1/admin/tenants:' || p_actor::text,
      decode(p_hash, 'hex'), 201, result, true);
  return result || jsonb_build_object('created', true);
end $$;
revoke all on function public.fn_platform_create_tenant_with_owner(uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.fn_platform_create_tenant_with_owner(uuid,uuid,jsonb,text) to service_role;
-- The four-argument call keeps its signature and body: reapplying an older baseline (rollback)
-- must not leave two signatures behind, which PostgREST answers with 300.
create or replace function public.fn_agencia_criar_cliente(p_agencia uuid,p_chave uuid,p_nome text,p_slug text)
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
-- The application calls this one: agency language on insert, then the region.
create or replace function public.fn_agencia_criar_cliente_regiao(p_agencia uuid,p_chave uuid,p_nome text,p_slug text,p_regiao jsonb default '{}'::jsonb)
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
 -- A client is born in the agency's language; the pipeline is seeded on this insert.
 insert into organizations(display_name,legal_name,slug,status,settings,created_by,locale)
 select btrim(p_nome),btrim(p_nome),p_slug,'active','{}'::jsonb,null,a.locale
 from organizations a where a.id=p_agencia returning id into v_id;
 -- Evita o trial do cadastro público: o acordo da agência já autorizou a inclusão.
 -- Ator real preservado antes de concluir a mesma transação.
 update organizations set created_by=auth.uid() where id=v_id;
 perform fn_apply_new_organization_region(v_id,p_regiao);
 insert into agencia_clientes(organization_id,agencia_id) values(v_id,p_agencia);
 insert into agencia_criacoes values(p_agencia,auth.uid(),p_chave,v_pedido,v_id);
 return jsonb_build_object('id',v_id,'created',true);
end; $$;
revoke all on function public.fn_agencia_criar_cliente_regiao(uuid,uuid,text,text,jsonb) from public,anon;
grant execute on function public.fn_agencia_criar_cliente_regiao(uuid,uuid,text,text,jsonb) to authenticated;
