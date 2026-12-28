-- manifest: an AI service address never carries a user or a password, whoever writes it; the stored ones lose them.
-- 9858: the address of an AI service has no user and no password.
-- `https://user:password@host` was kept in clear and shown to whoever reads the credentials screen. The application refuses
-- it, and so does every call; only a direct write to the database still got through. An address stored before loses the
-- user and the password and nothing else: no call ever left with them, because `fetch` refuses such an address. One with
-- no host was never an address, and none is kept.
-- The audit log says which row changed, never what was removed. Same rule as `urlComCredencial`.
do $address$
declare
  v_table text;
  v_login constant text := '^([[:space:][:cntrl:]]*[a-z][a-z0-9+.-]*:[/\\]*)[^/\\?#]*@';
begin
  foreach v_table in array array['ai_provider_credentials', 'ai_purpose_bindings'] loop
    continue when exists (
      select 1 from pg_catalog.pg_constraint
       where conname = v_table || '_base_url_without_login' and conrelid = ('public.' || v_table)::regclass);
    -- Nothing is written between the cleaning and the rule.
    execute format('lock table public.%I in share row exclusive mode', v_table);
    execute format($sql$
      with cleaned as (
        update public.%1$I
           set base_url = case regexp_replace(translate(base_url, E'\t\n\r', ''), $1 || '([/\\?#].*)?$', '', 'i')
                 when '' then %3$s else regexp_replace(translate(base_url, E'\t\n\r', ''), $1, '\1', 'i') end
         where translate(base_url, E'\t\n\r', '') ~* $1
        returning id, organization_id
      )
      insert into public.api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
      select organization_id, 'ai.address_login_removed', %2$L, id, true, '{"migration": "9858"}'::jsonb from cleaned
    $sql$, v_table, case v_table when 'ai_provider_credentials' then 'ai_provider_credential' else 'ai_purpose_binding' end,
      -- No host after the login: without it the path would become the host and receive the key. A credential then has no
      -- address; a binding with none would go to the provider's own, so it keeps one that never connects.
      case v_table when 'ai_provider_credentials' then 'null' else quote_literal('https://') end)
    using v_login;
    execute format(
      'alter table public.%I add constraint %I check (translate(base_url, E''\t\n\r'', '''') !~* %L)',
      v_table, v_table || '_base_url_without_login', v_login);
  end loop;
end
$address$;
