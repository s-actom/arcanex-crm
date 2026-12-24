-- 9832 - a personal call keeps both rules: the second factor and the number with no contact record
-- manifest: **A call from a personal number stays private with or without a contact record, and only for a session that proved its second factor.**
--
-- 9801 and 9816 each redefined the call field without the other's part. Runs after both.

create or replace function public.contato_pessoal(v public.voice_calls)
  returns boolean
  language sql
  stable
  security definer
  set search_path = public
as $$
  select case
    when exists (select 1 from public.voice_calls x
                  where x.id = v.id and x.organization_id = v.organization_id
                    and x.contact_id is not distinct from v.contact_id)
     and (current_setting('role') in ('none', 'service_role')
      or exists (select 1 from public.user_organizations u
                  where u.user_id = auth.uid() and u.organization_id = v.organization_id
                    and u.revoked_at is null
                    and (current_setting('arcanex.mfa_proven', true) = statement_timestamp()::text
                          || coalesce(current_setting('request.jwt.claim.sub', true), '')
                          || coalesce(current_setting('request.jwt.claims', true), '')
                         or public.fn_session_mfa_remember()))
      or public.fn_is_platform_admin())
    then case
      when v.contact_id is not null then
        coalesce((select k.is_personal from public.contacts k
                   where k.id = v.contact_id and k.organization_id = v.organization_id), false)
      else exists (
        select 1
          from unnest(public.fn_telefone_variantes(v.peer_phone)) as n(digitos)
          join lateral (
            select k.id from public.contacts k
             where k.organization_id = v.organization_id and k.is_personal
               and k.phone_number = '+' || n.digitos
            union all
            select k.id from public.contact_phones p
              join public.contacts k on k.id = p.contact_id and k.organization_id = p.organization_id
             where p.organization_id = v.organization_id and k.is_personal
               and p.phone_number = '+' || n.digitos
          ) pessoal on true)
    end
    else true
  end
$$;
revoke execute on function public.contato_pessoal(public.voice_calls) from public, anon;
grant  execute on function public.contato_pessoal(public.voice_calls) to authenticated, service_role;

notify pgrst, 'reload schema';
