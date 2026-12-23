-- 9838 - read-only platform support writes no notice for administrators
-- manifest: **Read-only platform support can no longer create or close, through the database API, the notices for administrators (data subject requests, erasure, money to check).** Reading is unchanged.
--
-- Read-only platform support keeps reading these notices and writes none of them, also when the same person is an
-- agent of the company: fn_is_platform_admin() is true for any scope.
drop policy if exists agent_inbox_items_de_admin_insert on public.agent_inbox_items;
create policy agent_inbox_items_de_admin_insert on public.agent_inbox_items
  as restrictive for insert
  with check (coalesce(ref_kind, '') not in ('lgpd_request', 'lgpd_apagamento', 'money_repair')
         or (select public.fn_is_platform_admin_full())
         or public.fn_role_at_least(organization_id, 'admin'));
drop policy if exists agent_inbox_items_de_admin_update on public.agent_inbox_items;
create policy agent_inbox_items_de_admin_update on public.agent_inbox_items
  as restrictive for update
  using (coalesce(ref_kind, '') not in ('lgpd_request', 'lgpd_apagamento', 'money_repair')
         or (select public.fn_is_platform_admin_full())
         or public.fn_role_at_least(organization_id, 'admin'))
  with check (coalesce(ref_kind, '') not in ('lgpd_request', 'lgpd_apagamento', 'money_repair')
         or (select public.fn_is_platform_admin_full())
         or public.fn_role_at_least(organization_id, 'admin'));

notify pgrst, 'reload schema';
