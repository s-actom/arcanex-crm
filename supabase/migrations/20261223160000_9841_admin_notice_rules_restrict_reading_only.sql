-- 9841 - the two rules for administrator notices restrict reading only
-- manifest: **The rules that hide administrator notices now apply to reading only; creating and closing them is decided by the 9838 rules.** Nobody gains or loses access to a notice.
--
-- As `for all` they also counted as write rules, and they name the platform administrator of any scope.
-- Deleting stays closed to signed-in users by `papel_minimo_delete`.

drop policy if exists agent_inbox_items_lgpd_so_admin on public.agent_inbox_items;
create policy agent_inbox_items_lgpd_so_admin on public.agent_inbox_items
  as restrictive for select
  using (coalesce(ref_kind, '') not in ('lgpd_request', 'lgpd_apagamento')
         or (select public.fn_is_platform_admin())
         or public.fn_role_at_least(organization_id, 'admin'));

drop policy if exists agent_inbox_items_money_so_admin on public.agent_inbox_items;
create policy agent_inbox_items_money_so_admin on public.agent_inbox_items
  as restrictive for select
  using (coalesce(ref_kind, '') <> 'money_repair'
         or (select public.fn_is_platform_admin())
         or public.fn_role_at_least(organization_id, 'admin'));

notify pgrst, 'reload schema';
