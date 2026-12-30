-- manifest: A Nuvemshop store belongs to one organization: the server alone writes the connection, the store number is unique, and connecting it elsewhere moves it in one transaction with an audit row.
-- ---- one Nuvemshop store belongs to one organization (migration 9861) ----
-- The connection of a Nuvemshop store is written by the server only. The store number is unique, and moving a store
-- to another organization is one transaction.

create or replace function public.fn_tenant_integrations_nuvemshop_is_server_only()
returns trigger language plpgsql set search_path = public, pg_temp as $fn$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.provider = 'nuvemshop' and new.store_metadata is distinct from '{}'::jsonb then
      raise exception 'nuvemshop_connection_is_server_only' using errcode = '42501';
    end if;
  elsif (old.provider = 'nuvemshop' or new.provider = 'nuvemshop')
    and (new.store_metadata, new.provider, new.organization_id)
        is distinct from (old.store_metadata, old.provider, old.organization_id) then
    raise exception 'nuvemshop_connection_is_server_only' using errcode = '42501';
  end if;
  return new;
end
$fn$;
revoke execute on function public.fn_tenant_integrations_nuvemshop_is_server_only() from public, anon, authenticated;

-- Connects a store to an organization and releases it from any other one, in one transaction.
-- Connections are rare, so one lock for all of them: it serializes two logins and cannot deadlock between them.
create or replace function public.fn_nuvemshop_connect_store(
  p_organization_id uuid,
  p_store_id text,
  p_access_token_encrypted bytea,
  p_webhook_secret_encrypted bytea,
  p_webhook_path_token text,
  p_scopes text[]
)
returns jsonb language plpgsql set search_path = public, pg_temp as $fn$
declare
  v_id uuid;
  v_released integer;
begin
  if p_organization_id is null or coalesce(btrim(p_store_id), '') = '' then
    raise exception 'nuvemshop_connect_without_organization_or_store' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('nuvemshop_connect_store', 0));

  -- The audit row goes to the organization that had the store, with ids only.
  with released as (
    update public.tenant_integrations
       set store_metadata = store_metadata - 'store_id',
           status = 'disconnected',
           status_reason = 'store_released_to_other_org',
           oauth_access_token_encrypted = '\x'::bytea,
           oauth_refresh_token_encrypted = null
     where provider = 'nuvemshop'
       and store_metadata->>'store_id' = p_store_id
       and organization_id <> p_organization_id
    returning id, organization_id
  )
  insert into public.api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
  select organization_id, 'nuvemshop.store_released_to_other_org', 'tenant_integration', id, true,
         jsonb_build_object('store_id', p_store_id)
    from released;
  get diagnostics v_released = row_count;

  insert into public.tenant_integrations as t (
    organization_id, provider, oauth_access_token_encrypted, scopes, status, store_metadata,
    webhook_path_token, webhook_secret_encrypted, webhook_subscriptions, last_sync_at)
  values (
    p_organization_id, 'nuvemshop', p_access_token_encrypted, coalesce(p_scopes, '{}'), 'healthy',
    jsonb_build_object('store_id', p_store_id), p_webhook_path_token, p_webhook_secret_encrypted,
    '{}'::jsonb, now())
  on conflict (organization_id, provider) do update
     set oauth_access_token_encrypted = excluded.oauth_access_token_encrypted,
         scopes = excluded.scopes,
         status = excluded.status,
         status_reason = null,
         store_metadata = excluded.store_metadata,
         webhook_path_token = excluded.webhook_path_token,
         webhook_secret_encrypted = excluded.webhook_secret_encrypted,
         webhook_subscriptions = excluded.webhook_subscriptions,
         last_sync_at = excluded.last_sync_at
  returning t.id into v_id;

  return jsonb_build_object('id', v_id, 'released', v_released);
end
$fn$;
revoke all on function public.fn_nuvemshop_connect_store(uuid, text, bytea, bytea, text, text[]) from public, anon, authenticated;
grant execute on function public.fn_nuvemshop_connect_store(uuid, text, bytea, bytea, text, text[]) to service_role;

-- ---- one Nuvemshop store belongs to one organization: rules and data (migration 9861) ----
create or replace trigger trg_tenant_integrations_nuvemshop_is_server_only
  before insert or update on public.tenant_integrations
  for each row execute function public.fn_tenant_integrations_nuvemshop_is_server_only();

-- A store number already held by more than one row is disconnected in all of them: a new login connects it again.
-- No row is deleted. The number moves to `store_id_desligado`, each organization gets a notice and an audit row.
do $store$
begin
  if to_regclass('public.tenant_integrations_nuvemshop_store_key') is not null then
    return;
  end if;
  lock table public.tenant_integrations in share row exclusive mode;

  with repeated as (
    select store_metadata->>'store_id' as store_id
      from public.tenant_integrations
     where provider = 'nuvemshop' and store_metadata->>'store_id' is not null
     group by 1 having count(*) > 1
  ), disconnected as (
    update public.tenant_integrations t
       set store_metadata = (t.store_metadata - 'store_id')
             || jsonb_build_object('store_id_desligado', t.store_metadata->'store_id'),
           status = 'disconnected',
           status_reason = 'store_number_repeated'
      from repeated r
     where t.provider = 'nuvemshop' and t.store_metadata->>'store_id' = r.store_id
    returning t.id, t.organization_id, r.store_id
  ), noticed as (
    insert into public.agent_inbox_items (organization_id, kind, severity, title, body)
    select x.organization_id, 'other', 'warn', w.title, w.body
      from disconnected x
      join public.organizations o on o.id = x.organization_id
      join (values
      ('en', 'Nuvemshop store disconnected',
       'The Nuvemshop store connection was turned off for safety. Connect the store again in Integrations.'),
      ('pt', 'Loja Nuvemshop desligada',
       'A conexão da loja Nuvemshop foi desligada por segurança. Conecte a loja novamente em Integrações.'),
      ('es', 'Tienda Nuvemshop desconectada',
       'La conexión de la tienda Nuvemshop se desactivó por seguridad. Vuelve a conectar la tienda en Integraciones.'),
      ('pt-PT', 'Loja Nuvemshop desligada',
       'A ligação da loja Nuvemshop foi desligada por segurança. Volte a ligar a loja em Integrações.'),
      ('fr', 'Boutique Nuvemshop déconnectée',
       'La connexion de la boutique Nuvemshop a été désactivée par sécurité. Reconnectez la boutique dans Intégrations.'),
      ('uk', 'Магазин Nuvemshop відключено',
       'З міркувань безпеки з''єднання з магазином Nuvemshop вимкнено. Підключіть магазин знову в розділі «Інтеграції».'),
      ('tr', 'Nuvemshop mağaza bağlantısı kesildi',
       'Nuvemshop mağaza bağlantısı güvenlik nedeniyle kapatıldı. Mağazayı Entegrasyonlar bölümünden yeniden bağlayın.'),
      ('zh', 'Nuvemshop 店铺已断开连接',
       '出于安全原因，Nuvemshop 店铺的连接已关闭。请在“集成”中重新连接店铺。'),
      ('nl', 'Nuvemshop-winkel losgekoppeld',
       'De koppeling met de Nuvemshop-winkel is om veiligheidsredenen uitgeschakeld. Koppel de winkel opnieuw via Integraties.')) as w(lang, title, body)
        on w.lang = case when o.locale = 'pt-PT' then o.locale
                   when split_part(o.locale, '-', 1) in ('pt', 'es', 'fr', 'tr', 'uk', 'zh', 'nl')
                        then split_part(o.locale, '-', 1) else 'en' end
    on conflict do nothing
  )
  insert into public.api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
  select organization_id, 'nuvemshop.store_released_to_other_org', 'tenant_integration', id, true,
         jsonb_build_object('store_id', store_id, 'reason', 'store_number_repeated', 'migration', '9861')
    from disconnected;

  create unique index tenant_integrations_nuvemshop_store_key
    on public.tenant_integrations ((store_metadata->>'store_id'))
    where provider = 'nuvemshop';
end
$store$;
