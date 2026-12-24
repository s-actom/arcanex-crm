-- Going back to a version older than this kit changes the code and the images, never the
-- database. The older app needs three things that the newer database closed. The kit applies this
-- file, in one transaction, before the older images start. It opens nothing that those versions
-- did not have open, and the next update closes them again: the baseline recreates or drops the
-- policies and revokes the grants every time it is applied. A database that never got that far is left as it is.
-- A version that brings this file does not need it; its presence is how the kit tells.
set local lock_timeout = '5s';

-- 1. A person sends a photo, a voice note or a document. The older app writes the row with the
--    person's own session, and `papel_minimo_insert` accepts only text from a session. The path must
--    be inside this very conversation, the rule of `isMediaPathOwnedBy`.
do $volta$
begin
  if exists (select 1 from pg_policy where polrelid = to_regclass('public.messages') and polname = 'papel_minimo_insert') then
    alter policy papel_minimo_insert on public.messages with check (
      (public.fn_role_at_least(organization_id, 'agent') or (select public.fn_is_platform_admin_full()))
      and direction = 'outbound'
      and sent_via in ('user', 'crm')
      and sent_by_user_id = (select auth.uid())
      and sent_on_behalf_of_user_id is null
      and media_url is null
      and (media_storage_path is null
           or (starts_with(media_storage_path, organization_id::text || '/' || conversation_id::text || '/')
               and media_storage_path !~ '(^|/)\.{0,2}(/|$)'
               and media_storage_path !~ '[\\%?#[:cntrl:]]')));
  end if;
end $volta$;

-- 2. The products screen reads the cost with the person's session. Without this grant the whole
--    list answers 42501, not only the cost.
grant select (custo_cents) on public.catalog_products to authenticated;

-- 3. The older app keeps the answer of each creation with the person's session. Without it, the
--    same request sent twice creates the message or the deal twice. `outbound_copies`, closed by the
--    same migration, stays closed: those versions reach it only from the server.
do $volta$
begin
  if to_regclass('public.idempotency_keys') is not null
     and not has_table_privilege('authenticated', 'public.idempotency_keys', 'insert') then
    drop policy if exists idempotency_tenant on public.idempotency_keys;
    create policy idempotency_tenant on public.idempotency_keys to authenticated
      using (organization_id in (select public.fn_user_org_ids()))
      with check (organization_id in (select public.fn_user_org_ids()));
    drop policy if exists idempotency_platform_creation_server_only on public.idempotency_keys;
    create policy idempotency_platform_creation_server_only on public.idempotency_keys as restrictive to authenticated
      using (endpoint not like '/api/v1/admin/tenants:%' and not tenant_creation_trusted)
      with check (endpoint not like '/api/v1/admin/tenants:%' and not tenant_creation_trusted);
    drop policy if exists support_write_insert on public.idempotency_keys;
    create policy support_write_insert on public.idempotency_keys as restrictive for insert to authenticated
      with check (public.fn_support_write_allowed(organization_id));
    drop policy if exists support_write_update on public.idempotency_keys;
    create policy support_write_update on public.idempotency_keys as restrictive for update to authenticated
      using (public.fn_support_write_allowed(organization_id))
      with check (public.fn_support_write_allowed(organization_id));
    grant select, insert, update on public.idempotency_keys to authenticated;
  end if;
end $volta$;

notify pgrst, 'reload schema';
