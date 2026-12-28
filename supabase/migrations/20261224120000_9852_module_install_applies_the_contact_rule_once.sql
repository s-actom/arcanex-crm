-- 9852 — installing a module applies the hidden-contact rule once, not twice, and works each rule out once.
--
-- The rule took more than half of an installation. On a slow or busy server that went over the eight
-- seconds the API gives a statement, and the installation was cancelled. The policies come out the same.
create or replace function public.fn_aplicar_contacto_escondido() returns void
language plpgsql set search_path = public as $$
declare t record; v_cmd text; v_regra text; v_read text;
begin
  if current_setting('arcanex.adiar_regra_do_contacto', true) = 'on' then return; end if;
  for t in
    select d.tabela
      from (select distinct p.tabela from private.fn_pendentes_do_contacto() p) d
      join pg_class c on c.relname = d.tabela and c.relnamespace = 'public'::regnamespace and c.relrowsecurity
     where has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'insert')
        or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete')
  loop
    -- 9852: one rule for reading, changing and deleting; working it out is what costs.
    v_read := private.fn_regra_do_contacto(t.tabela);
    foreach v_cmd in array array['select', 'insert', 'update', 'delete'] loop
      v_regra := null;
      if (v_cmd = 'select' or exists (
            select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.tabela and p.permissive = 'PERMISSIVE'
               and p.cmd in (upper(v_cmd), 'ALL') and p.roles && array['public', 'authenticated']::name[]))
         and (v_cmd <> 'insert' or t.tabela in ('crm_leads', 'conversations', 'crm_tasks', 'calendar_appointments')) then
        v_regra := case v_cmd when 'insert' then private.fn_ligacoes_do_contacto(t.tabela) else v_read end;
        -- A wanted rule that comes out empty would drop the policy without a word.
        if v_regra is null then raise exception 'contacto_escondido: empty rule for % (%)', t.tabela, v_cmd; end if;
      end if;
      perform private.fn_repor_politica(t.tabela, 'contacto_escondido_' || v_cmd, v_cmd,
        case when v_cmd <> 'insert' then v_regra end, case when v_cmd = 'insert' then v_regra end);
    end loop;
  end loop;
end $$;
revoke execute on function public.fn_aplicar_contacto_escondido() from public, anon, authenticated, service_role;

create or replace function public.fn_modulo_instalar(p_actor uuid, p_operation uuid, p_modulo text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_request jsonb := jsonb_build_object('kind', 'module_install', 'actor', p_actor, 'modulo', p_modulo);
  v_op public.extension_operations;
  v_deferred text := coalesce(current_setting('arcanex.adiar_regra_do_contacto', true), '');
begin
  perform public.fn_extensions_assert_actor(p_actor);
  if p_operation is null or p_modulo is null or p_modulo !~ '^[a-z][a-z0-9_]{1,40}$' then
    raise exception using errcode = 'P0001', message = 'extension_invalid_input';
  end if;

  -- A mesma trava das extensões: serializa com instalar/atualizar pacote E com a atualização do
  -- núcleo. O ator é conferido de novo depois dela, porque a autoridade pode ter mudado na espera.
  perform pg_advisory_xact_lock(255, 1);
  perform public.fn_extensions_assert_actor(p_actor);

  select * into v_op from public.extension_operations where id = p_operation;
  if found then
    if v_op.request_fingerprint <> public.fn_extensions_fingerprint(v_request) then
      raise exception using errcode = 'P0001', message = 'extension_idempotency_conflict';
    end if;
    return to_jsonb(v_op) || jsonb_build_object('applied_now', false);
  end if;

  -- A lista de módulos instaláveis é o conjunto de provisionadoras que EXISTEM. Não há segunda
  -- lista para divergir: um módulo oficial entra pela tripla migration + baseline + MANIFEST
  -- trazendo `fn_<modulo>_provisionar()`, e o invariante da onda 1 prova a forma dela.
  if to_regprocedure(format('public.fn_%s_provisionar()', p_modulo)) is null then
    raise exception using errcode = 'P0001', message = 'extension_module_unknown';
  end if;

  if public.fn_extensions_core_update_in_progress() then
    raise exception using errcode = 'P0001', message = 'extension_core_update_in_progress';
  end if;

  -- O nome só chega aqui depois de passar pelo slug e pela existência da função; `%I` o cita.
  -- 9852: the provisioner applies the hidden-contact rule too; put off, it runs once, below.
  perform set_config('arcanex.adiar_regra_do_contacto', 'on', true);
  execute format('select public.%I()', 'fn_' || p_modulo || '_provisionar');
  perform set_config('arcanex.adiar_regra_do_contacto', v_deferred, true);
  -- 9847: at the end, when every table and key of the module exists.
  perform public.fn_aplicar_contacto_escondido();

  insert into public.modulos_instalados (modulo, estado, instalado_por, reaplicado_em)
    values (p_modulo, 'ativo', p_actor, now())
    on conflict (modulo) do update
      set estado = 'ativo', motivo_suspensao = null, reaplicado_em = now();

  insert into public.extension_operations
      (id, kind, status, actor_id, name, request_fingerprint, request, result)
    values
      (p_operation, 'module_install', 'completed', p_actor, p_modulo,
       public.fn_extensions_fingerprint(v_request), v_request, jsonb_build_object('modulo', p_modulo))
    returning * into v_op;

  -- Tabela criada em tempo de execução é INVISÍVEL para a API até o PostgREST recarregar o
  -- schema. Sem isto, "instalar e usar, sem espera" (condição 3 do dono) seria falso: o módulo
  -- estaria instalado e o app receberia 404 ao consultá-lo. A notificação sai no commit.
  perform pg_notify('pgrst', 'reload schema');

  return to_jsonb(v_op) || jsonb_build_object('applied_now', true);
end $$;

revoke execute on function public.fn_modulo_instalar(uuid, uuid, text) from public, anon;
revoke execute on function public.fn_modulo_instalar(uuid, uuid, text) from authenticated;
grant execute on function public.fn_modulo_instalar(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';
