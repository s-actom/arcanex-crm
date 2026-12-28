-- 9831 - one door closes every table, whichever package created it
-- manifest: **A table created by a module, an extension or a later migration is closed in one place.** `fn_proteger_modulo_provisionado()` runs the tenant policies, the support locks, the table privileges, the second factor and the minimum role, in that order.
--
-- 9801 and 9802 each redefined the function without the other's part: whichever ran last silently
-- undid the other. Runs after both.

create or replace function public.fn_proteger_modulo_provisionado() returns void
language plpgsql set search_path = public as $$
begin
  perform public.fn_proteger_tabelas_de_organizacao();
  perform public.fn_aplicar_travas_de_suporte();
  perform public.fn_fechar_privilegios_de_tabela();   -- before the next two: both skip server-only tables
  perform public.fn_apply_mfa_session_locks();
  perform public.fn_aplicar_papel_minimo();
end $$;
revoke execute on function public.fn_proteger_modulo_provisionado() from public, anon, authenticated, service_role;

-- The call.
do $$ begin perform public.fn_proteger_modulo_provisionado(); end $$;

notify pgrst, 'reload schema';
