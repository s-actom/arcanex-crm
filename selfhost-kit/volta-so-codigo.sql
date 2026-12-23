-- Going back to a version older than this kit changes the code and the images, never the
-- database. The older app needs two things that the newer database closed. The kit applies this
-- file, in one transaction, before the older images start. It opens nothing that those versions
-- did not have open, and the next update closes both again: the baseline recreates the policy and
-- revokes the grant every time it is applied. A database that never got that far is left as it is.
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

notify pgrst, 'reload schema';
