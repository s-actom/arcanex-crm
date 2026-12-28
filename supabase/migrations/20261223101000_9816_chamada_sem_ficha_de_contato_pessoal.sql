-- manifest: **A call logged before the contact record existed stays hidden when the number belongs to a personal contact.** `contato_pessoal(voice_calls)` falls back to the number when the call has no `contact_id`.
-- A call logged before the contact record existed has `contact_id` null, so the
-- personal cut (9765) let it through with the number, even after the owner marked
-- that contact personal. The cut now also reads the number, main and extra,
-- with the ninth-digit variants. A number nobody marked personal stays visible.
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
                    and u.revoked_at is null)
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
