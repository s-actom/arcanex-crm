-- manifest: **"Hide other sellers' contacts" no longer asks one question per contact.** Who owns what is worked out once per statement; the minimum-role policies of the older tables too. Same rows visible and writable.

-- ---- permissoes: seller's contacts worked out once per statement (migration 9834) ----
-- "Hide contacts of other sellers": who owns what is worked out ONCE per statement, not once per contact.
-- Pairs (organization, contact): crm_leads.contact_id and conversations.contact_id do not tie the organization.
-- In `private`: a policy may call it, the API may not. It takes no organization from the caller.
create or replace function private.fn_contactos_com_dono(p_so_meus boolean)
returns table (organization_id uuid, contact_id uuid)
language sql stable security definer set search_path = '' as $$
  with ambito as materialized (
    select s.organization_id from public.fn_contact_scope() s where not s.org_wide_read
  )
  select l.organization_id, l.contact_id from public.crm_leads l
   where l.organization_id in (select a.organization_id from ambito a) and l.contact_id is not null
     and case when p_so_meus then l.owner_user_id = (select auth.uid()) else l.owner_user_id is not null end
  union
  select c.organization_id, c.contact_id from public.conversations c
   where c.organization_id in (select a.organization_id from ambito a) and c.contact_id is not null
     and case when p_so_meus then c.assigned_to_user_id = (select auth.uid()) else c.assigned_to_user_id is not null end
$$;
revoke all on function private.fn_contactos_com_dono(boolean) from public, anon;
grant execute on function private.fn_contactos_com_dono(boolean) to authenticated, service_role;

drop policy if exists tenant_isolation_contacts_read on public.contacts;
create policy tenant_isolation_contacts_read on public.contacts for select using (
  (select public.fn_is_platform_admin())
  or organization_id in (select s.organization_id from public.fn_contact_scope() s where s.org_wide_read)
  or (created_by_user_id = (select auth.uid())
      and organization_id in (select s.organization_id from public.fn_contact_scope() s))
  or (organization_id in (select s.organization_id from public.fn_contact_scope() s where not s.org_wide_read)
      and ((organization_id, id) in (select d.organization_id, d.contact_id from private.fn_contactos_com_dono(true) d)
           or (created_by_user_id is null
               and (organization_id, id) not in (select d.organization_id, d.contact_id from private.fn_contactos_com_dono(false) d))))
);

-- ---- permissoes: minimum-role policies ask once per statement (migration 9834) ----
-- The tables that already had the policies before 9802 kept one call per row. Same rule, asked once. Runs after every
-- block that creates them.
do $$
declare p record; v_q text; v_c text;
begin
  for p in select tablename, policyname, cmd, qual, with_check from pg_policies
            where schemaname='public' and policyname like 'papel\_minimo\_%' and permissive='RESTRICTIVE'
              and coalesce(qual, with_check) ~ '\mfn_role_at_least\(organization_id, ''\w+''::text\)' loop
    v_q := regexp_replace(p.qual,       '(?:public\.)?fn_role_at_least\(organization_id, (''\w+'')::text\)', 'organization_id in (select public.fn_orgs_com_papel(\1))', 'g');
    v_c := regexp_replace(p.with_check, '(?:public\.)?fn_role_at_least\(organization_id, (''\w+'')::text\)', 'organization_id in (select public.fn_orgs_com_papel(\1))', 'g');
    execute format('alter policy %I on public.%I %s %s', p.policyname, p.tablename,
      case when v_q is not null then format('using (%s)', v_q) end,
      case when v_c is not null then format('with check (%s)', v_c) end);
  end loop;
end $$;
