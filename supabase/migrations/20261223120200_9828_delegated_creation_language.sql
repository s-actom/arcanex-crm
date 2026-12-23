-- manifest: **Organizations created by the platform admin or by an agency are born in their language** (both inserts omitted locale, so the column default `en` seeded an English pipeline). Admin: `p_request.locale`, validated against the served languages, `en` when absent. Agency: the agency's own locale. Also renames the first stage of the Chinese pipeline for new organizations. Idempotent, mirrored in the baseline appendix.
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
 -- A client is born in the agency's language; the pipeline is seeded on this insert.
 insert into organizations(display_name,legal_name,slug,status,settings,created_by,locale)
 select btrim(p_nome),btrim(p_nome),p_slug,'active','{}'::jsonb,null,a.locale
 from organizations a where a.id=p_agencia returning id into v_id;
 -- Evita o trial do cadastro público: o acordo da agência já autorizou a inclusão.
 -- Ator real preservado antes de concluir a mesma transação.
 update organizations set created_by=auth.uid() where id=v_id;
 insert into agencia_clientes(organization_id,agencia_id) values(v_id,p_agencia);
 insert into agencia_criacoes values(p_agencia,auth.uid(),p_chave,v_pedido,v_id);
 return jsonb_build_object('id',v_id,'created',true);
end; $$;
revoke all on function public.fn_agencia_criar_cliente(uuid,uuid,text,text) from public,anon;
grant execute on function public.fn_agencia_criar_cliente(uuid,uuid,text,text) to authenticated;

create or replace function public.fn_seed_default_pipeline_for_org() returns trigger
    language plpgsql
    set search_path to 'public', 'pg_temp'
    as $$
declare
  v_pipeline_id uuid;
  v_locale text := coalesce(new.locale, 'en');
  v_name text;
  v_words jsonb;
  v_stages text[];
begin
  if v_locale = 'pt-BR' then
    v_name := 'Pedidos';
    v_words := jsonb_build_object('lead','Contato','lead_plural','Contatos','deal','Negócio','deal_plural','Negócios','won','Ganho','lost','Perdido','stage','Etapa','stage_plural','Etapas');
    v_stages := array['Carrinho abandonado','Aguardando pagamento','Pago','Em separação','Enviado','Entregue','Pós-venda','Cancelado'];
  elsif v_locale = 'pt-PT' then
    v_name := 'Encomendas';
    v_words := jsonb_build_object('lead','Contacto','lead_plural','Contactos','deal','Negócio','deal_plural','Negócios','won','Ganho','lost','Perdido','stage','Etapa','stage_plural','Etapas');
    v_stages := array['Carrinho abandonado','A aguardar pagamento','Pago','Em preparação','Enviado','Entregue','Pós-venda','Cancelado'];
  elsif v_locale = 'es' then
    v_name := 'Pedidos';
    v_words := jsonb_build_object('lead','Cliente','lead_plural','Clientes','deal','Pedido','deal_plural','Pedidos','won','Pagado','lost','Cancelado','stage','Etapa','stage_plural','Etapas');
    v_stages := array['Carrito abandonado','Esperando pago','Pagado','En preparación','Enviado','Entregado','Posventa','Cancelado'];
  elsif v_locale = 'fr' then
    v_name := 'Commandes';
    v_words := jsonb_build_object('lead','Client','lead_plural','Clients','deal','Commande','deal_plural','Commandes','won','Payé','lost','Annulé','stage','Étape','stage_plural','Étapes');
    v_stages := array['Panier abandonné','En attente de paiement','Payé','En préparation','Expédié','Livré','Après-vente','Annulé'];
  elsif v_locale = 'tr' then
    v_name := 'Siparişler';
    v_words := jsonb_build_object('lead','Müşteri','lead_plural','Müşteriler','deal','Sipariş','deal_plural','Siparişler','won','Ödendi','lost','İptal edildi','stage','Aşama','stage_plural','Aşamalar');
    v_stages := array['Terk edilen sepet','Ödeme bekleniyor','Ödendi','Hazırlanıyor','Kargoya verildi','Teslim edildi','Satış sonrası','İptal edildi'];
  elsif v_locale in ('zh', 'zh-CN') then
    v_name := '订单';
    v_words := jsonb_build_object('lead','客户','lead_plural','客户','deal','订单','deal_plural','订单','won','已付款','lost','已取消','stage','阶段','stage_plural','阶段');
    v_stages := array['购物车未结算','待付款','已付款','处理中','已发货','已送达','售后','已取消'];
  else
    -- A locale without a translation gets English, on purpose.
    v_name := 'Orders';
    v_words := jsonb_build_object('lead','Customer','lead_plural','Customers','deal','Order','deal_plural','Orders','won','Paid','lost','Cancelled','stage','Stage','stage_plural','Stages');
    v_stages := array['Abandoned cart','Awaiting payment','Paid','Processing','Shipped','Delivered','After-sales','Cancelled'];
  end if;

  insert into public.crm_pipelines (organization_id, name, slug, is_default, position, vocabulary)
  values (new.id, v_name, 'pedidos', true, 1000, v_words)
  returning id into v_pipeline_id;

  -- Slugs, order and won/lost are the same in every language; only the names change.
  insert into public.crm_stages (organization_id, pipeline_id, name, slug, position, is_won, is_lost)
  select new.id, v_pipeline_id, v_stages[t.ord], t.slug, t.ord * 1000, t.slug = 'pago', t.slug = 'cancelado'
    from unnest(array['carrinho_abandonado','aguardando_pagamento','pago','em_separacao','enviado','entregue','pos_venda','cancelado']) with ordinality as t(slug, ord);
  return new;
end$$;
