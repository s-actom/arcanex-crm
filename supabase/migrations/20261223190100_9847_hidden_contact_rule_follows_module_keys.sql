-- 9847 - the hidden-contact rule follows the keys a module creates
-- manifest: **Sale entries of a hidden contact are hidden in installs with the finance module.** The rule of 9845 was written before the module created `financial_entries.sale_id`, so a restricted seller read the entries of another seller's sale until the next update. It is now applied after the key exists. Updating fixes an install that already has the module.
--
-- The policies are written from the foreign keys that exist. So they are applied again where a key is born, and at
-- the end of the two doors that run a module's provisioner.

create or replace function public.fn_modulo_instalar(p_actor uuid, p_operation uuid, p_modulo text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_request jsonb := jsonb_build_object('kind', 'module_install', 'actor', p_actor, 'modulo', p_modulo);
  v_op public.extension_operations;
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
  execute format('select public.%I()', 'fn_' || p_modulo || '_provisionar');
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

create or replace function public.fn_reaplicar_modulos_instalados()
returns void language plpgsql set search_path = public, pg_temp as $$
declare
  r record;
begin
  for r in select modulo from public.modulos_instalados order by modulo loop
    begin
      if to_regprocedure(format('public.fn_%s_provisionar()', r.modulo)) is null then
        raise exception 'a provisionadora de % não existe nesta versão', r.modulo;
      end if;
      execute format('select public.%I()', 'fn_' || r.modulo || '_provisionar');
      update public.modulos_instalados
        set estado = 'ativo', motivo_suspensao = null, reaplicado_em = now()
        where modulo = r.modulo;
    exception
      -- Disputa de trava com o app no ar NÃO é defeito do módulo: relançar desfaz esta
      -- passada inteira (nenhum módulo é marcado), e o texto do Postgres — "deadlock
      -- detected", "could not obtain lock" — é o que o kit reconhece como disputa e o faz
      -- aplicar de novo. Suspender aqui tiraria do ar um módulo que só precisava esperar.
      -- Falta de memória ou de disco (classe 53) também é do servidor, e não do módulo.
      when deadlock_detected or serialization_failure or lock_not_available or insufficient_resources then
        raise;
      when others then
        update public.modulos_instalados
          set estado = 'suspenso', motivo_suspensao = sqlerrm
          where modulo = r.modulo;
    end;
  end loop;
  -- 9847: at the end, when every table and key of the modules exists.
  if to_regprocedure('public.fn_aplicar_contacto_escondido()') is not null then
    perform public.fn_aplicar_contacto_escondido();
  end if;
  perform pg_notify('pgrst', 'reload schema');
end $$;

create or replace function public.fn_financeiro_ligar_caixa_a_comanda()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  -- A closed sale takes no new or removed lines (migration 9811). Installed here because the
  -- provisioner calls this routine, so a module installed later gets the guard too. The guard
  -- function is created by a later block on the first pass of the baseline.
  if to_regclass('public.sale_items') is not null
     and to_regprocedure('public.fn_guard_closed_sale_items()') is not null then
    drop trigger if exists trg_guard_closed_sale_items on public.sale_items;
    create trigger trg_guard_closed_sale_items
      before insert or delete or update of organization_id, sale_id, quantity, unit_price_cents, discount_cents, total_cents
      on public.sale_items
      for each row execute function public.fn_guard_closed_sale_items();
  end if;

  if to_regclass('public.financial_entries') is null
     or to_regclass('public.sales') is null then
    return;
  end if;
  if exists (
    select 1
      from pg_constraint c
      join pg_attribute a
        on a.attrelid = c.conrelid
       and a.attnum = any (c.conkey)
     where c.contype = 'f'
       and c.conrelid = 'public.financial_entries'::regclass
       and c.confrelid = 'public.sales'::regclass
       and a.attname = 'sale_id'
  ) then
    return;
  end if;
  -- `drop constraint if exists` + `add` é a forma canônica do apêndice
  -- (`tests/unit/baseline-reaplicavel.test.ts:102`): o Postgres não tem
  -- `add constraint if not exists`, e sem o drop o update.sh do clone erra
  -- `already exists` quando o nome já nasceu de uma passada anterior. Aqui o
  -- drop só executa quando NENHUMA FK da relação existe (a guarda acima), então
  -- ele não desfaz `financial_entries_sale_id_fkey` da main.
  alter table public.financial_entries
    drop constraint if exists financeiro_sale_id_fkey,
    add constraint financeiro_sale_id_fkey
    foreign key (sale_id) references public.sales(id) on delete set null;
  -- 9847: the key is born after the provisioner protected its tables; the hidden-contact rule follows it. The rule
  -- does not exist yet on the first pass of the baseline, where the junction at the end applies it.
  if to_regprocedure('public.fn_aplicar_contacto_escondido()') is not null then
    perform public.fn_aplicar_contacto_escondido();
  end if;
end $f$;

-- Installs that already have the module.
select public.fn_aplicar_contacto_escondido();

notify pgrst, 'reload schema';
