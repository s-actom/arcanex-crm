-- manifest: Every link between two tables with an organization only accepts a row of the same organization, also in modules installed later; reversals and recurring entries count only their own organization; old links that do not fit are turned off with a notice, and financial rows are only reported.
-- ---- a link between rows stays inside one organization: functions (migration 9865) ----

-- Checks the columns of the list by name and the column/table pairs given as trigger arguments. Only what changes is
-- checked. An id that does not exist and an id of another organization get the same refusal. A target with no
-- organization is a platform row and is accepted.
create or replace function public.fn_vinculos_da_organizacao_da_linha()
returns trigger language plpgsql security definer
set search_path = '' as $$
declare
  v_linha jsonb := to_jsonb(new);
  v_antes jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_pares text[] := array[
    'lead_id', 'crm_leads', 'crm_lead_id', 'crm_leads', 'contact_id', 'contacts',
    'conversation_id', 'conversations', 'demanda_id', 'demandas',
    'message_id', 'messages', 'recurrence_source_id', 'crm_tasks']::text[] || tg_argv;
  v_coluna text;
  v_achou boolean;
begin
  for i in 1 .. array_length(v_pares, 1) by 2 loop
    v_coluna := v_pares[i];
    continue when v_linha ->> v_coluna is null
      or (v_antes ->> v_coluna = v_linha ->> v_coluna
          and (v_linha ->> 'organization_id' is null
               or v_antes ->> 'organization_id' = v_linha ->> 'organization_id'));
    execute format(
      'select exists (select 1 from public.%I where id = $1 and (organization_id = $2 or organization_id is null))',
      v_pares[i + 1])
      into v_achou
      using (v_linha ->> v_coluna)::uuid, (v_linha ->> 'organization_id')::uuid;
    if not v_achou then
      raise exception 'vinculos_da_organizacao_da_linha' using errcode = '23503';
    end if;
  end loop;
  return null;
end $$;
revoke execute on function public.fn_vinculos_da_organizacao_da_linha() from public, anon, authenticated, service_role;

-- The same answer for a signed-in person, given before unique keys and the rules of each table, so that an id of
-- another organization is refused exactly like one that does not exist. A row of an organization the person does not
-- belong to is left to the table policy, which refuses it whatever the id.
-- A function of its own: the one above answers null, which before a write would discard the row.
-- Inside one statement, a row comes after the one it points to.
create or replace function public.fn_vinculos_da_organizacao_antes()
returns trigger language plpgsql security definer
set search_path = '' as $$
declare
  v_linha jsonb := to_jsonb(new);
  v_antes jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_achou boolean;
begin
  for i in 0 .. tg_nargs - 1 by 2 loop
    continue when v_linha ->> tg_argv[i] is null
      -- Unchanged: a change of organization has its own rule, and the check after the write covers the rest.
      or v_antes ->> tg_argv[i] = v_linha ->> tg_argv[i]
      -- A row that points to itself is not stored yet.
      or (tg_argv[i + 1] = tg_table_name and v_linha ->> tg_argv[i] = v_linha ->> 'id');
    execute format(
      'select exists (select 1 from public.%I where id = $1 and (organization_id = $2 or organization_id is null))',
      tg_argv[i + 1])
      into v_achou
      using (v_linha ->> tg_argv[i])::uuid, (v_linha ->> 'organization_id')::uuid;
    if not v_achou then
      if not exists (select 1 from public.fn_user_org_ids() o where o = (v_linha ->> 'organization_id')::uuid) then
        return new;
      end if;
      raise exception 'vinculos_da_organizacao_da_linha' using errcode = '23503';
    end if;
  end loop;
  return new;
end $$;
revoke execute on function public.fn_vinculos_da_organizacao_antes() from public, anon, authenticated, service_role;

-- Keeps both triggers on every table where a signed-in user writes a key between two tables that have an organization,
-- and on the tables of the list below. Read from the catalog, so a module installed later is covered by running it again.
create or replace function public.fn_aplicar_vinculos_da_organizacao()
returns void language plpgsql set search_path = public, pg_temp as $$
declare
  -- Tables where the rule holds for every writer, the server included. Elsewhere it holds for the session.
  c_every_writer constant text[] := array[
    'crm_tasks', 'calendar_appointments', 'crm_lead_activities', 'ai_agent_versions', 'ai_chunks', 'ai_router_members',
    'ai_routers', 'demandas', 'followup_enrollment_events', 'followup_enrollments', 'followup_flow_pointers',
    'import_rows', 'lead_field_proposals', 'webhook_sources', 'channel_sessions',
    'financial_accounts', 'financial_entries', 'account_plans', 'recurring_entries', 'payment_methods', 'sales',
    'sale_items', 'commission_rules', 'commissions', 'loyalty_ledger', 'honorarios_contratos', 'honorarios_parcelas',
    'pagamento_recebimentos', 'vendas_registradas'];
  t record;
  v_every boolean;
  v_pairs text[];
  v_bytes bytea;
  v_args text;
  v_name text;
  i integer;
begin
  for t in
    with org as (
      select c.oid, c.relname, a.attnum as org_col
        from pg_catalog.pg_class c
        join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    ), link as (
      select s.oid, s.relname, a.attname::text as col, d.relname::text as target,
             -- A composite key to the same target already says it, but only when its other columns are required:
             -- a key with a null in it is not checked.
             bool_and(not exists (select 1 from pg_catalog.pg_constraint z
                          where z.conrelid = k.conrelid and z.confrelid = k.confrelid and z.contype = 'f'
                            and z.conkey @> array[p.src_col, s.org_col]
                            and not exists (select 1 from pg_catalog.pg_attribute n
                                             where n.attrelid = z.conrelid and n.attnum = any (z.conkey)
                                               and n.attnum <> p.src_col and not n.attnotnull))) as single
        from pg_catalog.pg_constraint k
        join org s on s.oid = k.conrelid
        join org d on d.oid = k.confrelid
        cross join lateral unnest(k.conkey, k.confkey) as p(src_col, dst_col)
        join pg_catalog.pg_attribute a on a.attrelid = k.conrelid and a.attnum = p.src_col
        join pg_catalog.pg_attribute f on f.attrelid = k.confrelid and f.attnum = p.dst_col
       where k.contype = 'f' and k.conparentid = 0
         and f.attname = 'id' and a.attname <> 'organization_id'
         and (s.relname = any (c_every_writer)
              or pg_catalog.has_any_column_privilege('authenticated', s.oid, 'insert')
              or pg_catalog.has_any_column_privilege('authenticated', s.oid, 'update'))
       group by s.oid, s.relname, a.attname, d.relname
    )
    select oid, relname::text as name,
           -- The pairs the function already knows by name are not repeated as arguments.
           -- crm_leads already refuses the contact before the write (0403), with the answer the app reads.
           array_agg(array[col, target] order by col, target)
             filter (where (relname, col) <> ('crm_leads', 'contact_id')) as all_pairs,
           bool_or(single) as needs_after,
           coalesce(array_agg(array[col, target] order by col, target) filter (where single and (col, target) not in (
             ('lead_id', 'crm_leads'), ('crm_lead_id', 'crm_leads'), ('contact_id', 'contacts'),
             ('conversation_id', 'conversations'), ('demanda_id', 'demandas'),
             ('message_id', 'messages'), ('recurrence_source_id', 'crm_tasks'))), '{}') as pairs
      from link
     group by oid, relname
     order by relname
  loop
    foreach v_name in array array['0_vinculos_da_organizacao_antes', '0_vinculos_da_organizacao_da_linha'] loop
      continue when v_name like '%_da_linha' and not t.needs_after;
      v_every := v_name like '%_da_linha' and t.name = any (c_every_writer);
      v_pairs := case when v_name like '%_antes' then t.all_pairs else t.pairs end;
      v_bytes := ''::bytea;
      v_args := '';
      for i in 1 .. coalesce(array_length(v_pairs, 1), 0) loop
        v_bytes := v_bytes || convert_to(v_pairs[i][1], 'UTF8') || '\x00'::bytea
                           || convert_to(v_pairs[i][2], 'UTF8') || '\x00'::bytea;
        v_args := v_args || case when i > 1 then ', ' else '' end || format('%L, %L', v_pairs[i][1], v_pairs[i][2]);
      end loop;
      -- Nothing to change: no lock is taken.
      continue when exists (
        select 1 from pg_catalog.pg_trigger g
         where g.tgrelid = t.oid and g.tgname = v_name
           and g.tgargs = v_bytes and (g.tgqual is null) = v_every and g.tgenabled = 'O');
      execute format(
        'create or replace trigger %I %s insert or update on public.%I for each row %s execute function public.%I(%s)',
        v_name, case when v_name like '%_antes' then 'before' else 'after' end, t.name,
        case when not v_every then 'when (current_user in (''authenticated'', ''anon''))' else '' end,
        'fn_' || substr(v_name, 3), v_args);
    end loop;
  end loop;
end $$;
revoke execute on function public.fn_aplicar_vinculos_da_organizacao() from public, anon, authenticated, service_role;

-- A module installed or applied again gets the rule on its tables.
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
  perform public.fn_aplicar_vinculos_da_organizacao();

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
      -- Falta de memória ou de disco (classe 53, e 58030) também é do servidor, e não do módulo.
      when deadlock_detected or serialization_failure or lock_not_available or insufficient_resources or io_error then
        raise;
      when others then
        update public.modulos_instalados
          set estado = 'suspenso', motivo_suspensao = sqlstate || ': ' || case when sqlstate like '22%'
                -- class 22 quotes the value it refused, which a customer may have written
                then regexp_replace(sqlerrm, '["''`«»„“”‘’‚‹›「『].*$', '...') else sqlerrm end
          where modulo = r.modulo;
    end;
  end loop;
  -- 9847: at the end, when every table and key of the modules exists.
  if to_regprocedure('public.fn_aplicar_contacto_escondido()') is not null then
    perform public.fn_aplicar_contacto_escondido();
  end if;
  if to_regprocedure('public.fn_aplicar_vinculos_da_organizacao()') is not null then
    perform public.fn_aplicar_vinculos_da_organizacao();
  end if;
  perform pg_notify('pgrst', 'reload schema');
end $$;

-- A version that is not a draft lets go of a channel that belongs to another organization.
create or replace function public.fn_ai_agent_version_content_immutable() returns trigger
-- search_path fixo na PRÓPRIA definição: um create or replace sem a cláusula
-- apaga o alter function ... set search_path da 0521 (invariante
-- tests/invariants/avisos-do-security-advisor.test.ts).
language plpgsql set search_path = '' as $fn$
begin
  if old.status <> 'draft' and (
       new.system_prompt          is distinct from old.system_prompt
    or new.provider               is distinct from old.provider
    or new.model                  is distinct from old.model
    or (new.credential_id is distinct from old.credential_id
        and not (new.credential_id is null and exists (
          select 1 from public.ai_provider_credentials c
           where c.id = old.credential_id and c.organization_id <> old.organization_id)))
    or new.tool_ids               is distinct from old.tool_ids
    or new.trigger_config         is distinct from old.trigger_config
    -- A channel or a key of another organization can be cleared, never replaced.
    or (new.channel_session_id is distinct from old.channel_session_id
        and not (new.channel_session_id is null and exists (
          select 1 from public.channel_sessions s
           where s.id = old.channel_session_id and s.organization_id <> old.organization_id)))
    or new.max_steps              is distinct from old.max_steps
    or new.token_budget           is distinct from old.token_budget
    or new.cost_budget_cents      is distinct from old.cost_budget_cents
    or new.history_message_window is distinct from old.history_message_window
    or new.history_token_window   is distinct from old.history_token_window
    or new.handoff_keywords       is distinct from old.handoff_keywords
    or new.handoff_tool_enabled   is distinct from old.handoff_tool_enabled
    or new.handoff_legal_enabled  is distinct from old.handoff_legal_enabled
    or new.followup               is distinct from old.followup
    or new.multimodal_input       is distinct from old.multimodal_input
    or new.video_frames_enabled   is distinct from old.video_frames_enabled
    or new.image_vision_enabled   is distinct from old.image_vision_enabled
    or new.split_messages         is distinct from old.split_messages
    or new.split_max_chars        is distinct from old.split_max_chars
    or new.cases_enabled          is distinct from old.cases_enabled
    or new.operator_enabled       is distinct from old.operator_enabled
    or new.operator_model         is distinct from old.operator_model
    or new.operator_tool_ids      is distinct from old.operator_tool_ids
    or new.pipeline_ids           is distinct from old.pipeline_ids
    or new.knowledge_source_ids   is distinct from old.knowledge_source_ids
    or new.skill_names            is distinct from old.skill_names
    or new.proposal_ai_draft_enabled is distinct from old.proposal_ai_draft_enabled
    or new.inbound_debounce_ms    is distinct from old.inbound_debounce_ms
    or new.reply_min_interval_ms  is distinct from old.reply_min_interval_ms
    or new.voz_enabled            is distinct from old.voz_enabled
    or new.voz_quando             is distinct from old.voz_quando
    or new.reserve_provider       is distinct from old.reserve_provider
    or new.reserve_model          is distinct from old.reserve_model
    or new.version_number         is distinct from old.version_number
    or new.agent_id               is distinct from old.agent_id
    or new.organization_id        is distinct from old.organization_id
  ) then
    raise exception 'ai_agent_versions % é imutável (status=%): mudança de conteúdo = versão draft nova; rollback = revert (clona + publica)',
      old.id, old.status;
  end if;
  return new;
end;
$fn$;

-- A sale is answered as reversed only when the money went back inside its organization.
create or replace function public.fn_estornar_comanda(p_org uuid, p_sale uuid, p_motivo text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  -- ⚠️ `record` e NÃO `%rowtype`, por D7 da ADR-0002 (medido: `%rowtype` contra
  -- tabela do módulo ausente faz a CRIAÇÃO da função falhar).
  v_sale   record;
  v_orig   record;
  v_novo   uuid;
begin
  if auth.uid() is null or not public.fn_role_at_least(p_org, 'manager') then
    raise exception 'estorno_forbidden' using errcode = '42501';
  end if;
  if to_regclass('public.sales') is null then
    raise exception 'modulo_nao_instalado' using errcode = 'P0001',
      hint = 'O módulo financeiro não está instalado nesta instalação.';
  end if;

  select * into v_sale from public.sales
   where id = p_sale and organization_id = p_org for update;
  if not found then raise exception 'comanda_nao_encontrada' using errcode = 'P0002'; end if;
  if v_sale.status <> 'finalized' then
    raise exception 'comanda_nao_finalizada' using errcode = '22023';
  end if;
  if v_sale.reversed_at is not null then
    -- Not answered as reversed while an entry is missing or has no counter-entry of its own.
    if exists (
      select 1 from public.financial_entries e
       where e.sale_id = p_sale and e.organization_id = p_org and e.origin = 'sale'
         and not exists (
         select 1 from public.financial_entries r
          where r.organization_id = p_org and r.reverses_entry_id = e.id
            and r.direction <> e.direction and r.amount_cents = e.amount_cents
            and r.currency = e.currency and r.account_id = e.account_id and r.status = 'paid'))
       or (v_sale.total_cents > 0 and not exists (
         select 1 from public.financial_entries e
          where e.sale_id = p_sale and e.organization_id = p_org and e.origin = 'sale')) then
      raise exception 'estorno_incompleto' using errcode = 'P0001';
    end if;
    return jsonb_build_object('sale_id', v_sale.id, 'ja_estornada', true);
  end if;

  update public.sales set reversed_at = now(), reverse_reason = p_motivo where id = p_sale;

  -- O contra-lançamento de cada entrada da comanda. A original NÃO é tocada:
  -- ela está paga e é imutável (o trigger acima recusaria).
  for v_orig in
    select * from public.financial_entries e
     where e.sale_id = p_sale and e.organization_id = p_org and e.origin = 'sale'
       -- A counter-entry is one of this organization that paid the same amount back from the same account.
       and not exists (
         select 1 from public.financial_entries r
          where r.organization_id = p_org and r.reverses_entry_id = e.id
            and r.direction <> e.direction and r.amount_cents = e.amount_cents
            and r.currency = e.currency and r.account_id = e.account_id and r.status = 'paid')
  loop
    -- #6240 — o contra-lançamento cai no dia CIVIL da organização no instante
    -- do estorno, a mesma régua da entrada original.
    insert into public.financial_entries
      (organization_id, account_id, account_plan_id, sale_id, direction, amount_cents,
       currency, description, entry_date, status, paid_at, origin, reverses_entry_id, created_by_user_id)
    values (
      p_org, v_orig.account_id, v_orig.account_plan_id, p_sale,
      case when v_orig.direction = 'in' then 'out' else 'in' end,
      v_orig.amount_cents, v_orig.currency,
      format('Estorno da comanda #%s', v_sale.number),
      public.fn_dia_civil_da_organizacao(p_org, now()), 'paid', now(), 'reversal',
      v_orig.id, auth.uid()
    )
    returning id into v_novo;
  end loop;

  -- Every entry of the sale has its counter-entry, or nothing is recorded.
  if exists (
      select 1 from public.financial_entries e
       where e.sale_id = p_sale and e.organization_id = p_org and e.origin = 'sale'
         and not exists (
         select 1 from public.financial_entries r
          where r.organization_id = p_org and r.reverses_entry_id = e.id
            and r.direction <> e.direction and r.amount_cents = e.amount_cents
            and r.currency = e.currency and r.account_id = e.account_id and r.status = 'paid'))
       or (v_sale.total_cents > 0 and not exists (
         select 1 from public.financial_entries e
          where e.sale_id = p_sale and e.organization_id = p_org and e.origin = 'sale')) then
    raise exception 'estorno_incompleto' using errcode = 'P0001';
  end if;

  -- A comissão vira 'reversed' — não some, porque ela existiu e alguém pode já
  -- ter sido pago por ela.
  update public.commissions c
     set status = 'reversed', reversed_at = now()
    from public.sale_items i
   where c.organization_id = p_org and c.sale_item_id = i.id and i.organization_id = p_org and i.sale_id = p_sale
     and c.status <> 'reversed';

  -- E o ponto de fidelidade volta como movimento NEGATIVO, nunca apagando o
  -- ganho: o livro-razão conta as duas coisas.
  insert into public.loyalty_ledger
    (organization_id, contact_id, points, reason, sale_id, idempotency_key, created_by_user_id)
  select p_org, v_sale.contact_id, -l.points, 'Estorno da comanda', p_sale,
         format('reversal:%s', p_sale), auth.uid()
    from public.loyalty_ledger l
   where l.sale_id = p_sale and l.organization_id = p_org and l.points > 0
     and v_sale.contact_id is not null
  on conflict do nothing;

  return jsonb_build_object('sale_id', v_sale.id, 'estornada', true);
end $$;

revoke execute on function public.fn_estornar_comanda(uuid, uuid, text) from public, anon;
grant execute on function public.fn_estornar_comanda(uuid, uuid, text) to authenticated;

-- The readers below follow a link only inside the organization.
create or replace function public.fn_enrollment_superficie_coerente()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_surface text;
begin
  select p.surface into v_surface
    from public.followup_flow_pointers p
   where p.id = new.pointer_id and p.organization_id = new.organization_id;
  if v_surface = 'atendimento' and new.status not in ('coletando','completed','cancelled','dead') then
    raise exception 'roteiro de atendimento só roda como coletando (status %)', new.status
      using errcode = '23514';
  end if;
  if v_surface is distinct from 'atendimento' and new.status = 'coletando' then
    raise exception 'coletando é exclusivo de roteiro de atendimento'
      using errcode = '23514';
  end if;
  return new;
end
$$;

revoke all on function public.fn_enrollment_superficie_coerente() from public;
revoke execute on function public.fn_enrollment_superficie_coerente() from anon;
revoke execute on function public.fn_enrollment_superficie_coerente() from authenticated;

create or replace function public.fn_atrito_metrics(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_abandono_horas int default 72,
  p_repeticao_min float8 default 0.7,
  p_espera_horas int default 4
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  -- DENOMINADOR DEFINITIVO: demandas encerradas na janela. Não mais os casos.
  demandas_j as (
    select d.id, d.agent_case_id, d.aberta_em, d.fechada_em, d.desfecho
      from public.demandas d
     where d.organization_id = p_org
       and d.fechada_em is not null
       and d.fechada_em >= p_from
       and d.fechada_em <  p_to
  ),
  -- Turnos: mensagens de TODAS as conversas da demanda (N:N), dentro da vida
  -- dela. Uma demanda que atravessou dois canais soma os dois.
  turnos as (
    select d.id,
           (select count(*)
              from public.demanda_conversas dc
              join public.messages m
                on m.conversation_id = dc.conversation_id
               and m.organization_id = p_org
               and m.sent_at >= d.aberta_em
               and m.sent_at <  d.fechada_em
             where dc.demanda_id = d.id) as n
      from demandas_j d
  ),
  -- Insistência: só existe onde houve caso. O payload declara o denominador
  -- próprio (`demandas_com_caso`) para o número não ser lido como se fosse
  -- sobre o total.
  insistencia as (
    select avg(c.followup_attempts)::float8 as media,
           max(c.followup_attempts)         as maximo,
           count(*)                         as base
      from demandas_j d
      join public.agent_cases c on c.id = d.agent_case_id and c.organization_id = p_org
  ),
  humano as (
    select e.case_id, count(*) as intervencoes, min(e.created_at) as primeiro_toque
      from public.agent_case_events e
      join demandas_j d on d.agent_case_id = e.case_id
     where e.organization_id = p_org and e.actor_kind = 'human'
     group by e.case_id
  ),
  espera_fila as (
    select extract(epoch from (h.primeiro_toque - d.aberta_em)) as segundos
      from demandas_j d join humano h on h.case_id = d.agent_case_id
     where h.primeiro_toque > d.aberta_em
  ),
  retrabalho as (
    select count(distinct e.case_id) as n
      from public.agent_case_events e
      join demandas_j d on d.agent_case_id = e.case_id
     where e.organization_id = p_org
       and (e.kind = 'escalated' or e.human_action = 'escalate')
  ),
  abandono as (
    select
      count(*) filter (
        where cv.last_outbound_at >= p_from and cv.last_outbound_at < p_to
          and (cv.last_inbound_at is null or cv.last_outbound_at > cv.last_inbound_at)
          and cv.last_outbound_at < now() - make_interval(hours => p_abandono_horas)
          and cv.status not in ('resolved', 'closed')
      ) as abandonadas,
      count(*) as com_fala_nossa
      from public.conversations cv
     where cv.organization_id = p_org
       and (
         (cv.last_outbound_at >= p_from and cv.last_outbound_at < p_to)
         -- O carimbo prova o último envio. O histórico preserva os envios
         -- anteriores quando um follow-up desloca esse carimbo para outro dia.
         or cv.id in (
           select m.conversation_id
             from public.messages m
            where m.organization_id = p_org and m.direction = 'outbound'
              and m.status in ('sent', 'delivered', 'read')
              and m.sent_at >= p_from and m.sent_at < p_to
         )
       )
  ),
  -- INVARIANTE 4, agora VERIFICÁVEL: demanda aberta sem próximo passo é o
  -- vazamento que a doutrina proíbe. Antes da 0119 isto não era enumerável.
  sem_proximo_passo as (
    select count(*) as n
      from public.demandas d
     where d.organization_id = p_org
       and d.fechada_em is null
       and d.proximo_passo is null
  ),
  demandas_abertas as (
    select count(*) as n from public.demandas d
     where d.organization_id = p_org and d.fechada_em is null
  ),
  inbounds as (
    select m.conversation_id, m.sent_at, m.body,
           lag(m.body)    over (partition by m.conversation_id order by m.sent_at) as body_anterior,
           lag(m.sent_at) over (partition by m.conversation_id order by m.sent_at) as sent_at_anterior
      from public.messages m
     where m.organization_id = p_org and m.direction = 'inbound' and m.body is not null
       and m.sent_at >= p_from and m.sent_at < p_to
  ),
  repeticao as (
    select
      count(*) filter (
        where i.body_anterior is not null
          and exists (select 1 from public.messages o
                       where o.organization_id = p_org and o.conversation_id = i.conversation_id
                         and o.direction = 'outbound'
                         and o.sent_at > i.sent_at_anterior and o.sent_at < i.sent_at)
          and public.fn_atrito_jaccard(i.body, i.body_anterior) >= p_repeticao_min
      ) as repetidas,
      count(*) filter (
        where i.body_anterior is not null
          and exists (select 1 from public.messages o
                       where o.organization_id = p_org and o.conversation_id = i.conversation_id
                         and o.direction = 'outbound'
                         and o.sent_at > i.sent_at_anterior and o.sent_at < i.sent_at)
      ) as com_resposta_no_meio
      from inbounds i
  ),
  espera_calada as (
    select count(*) filter (where prox.espera_s > p_espera_horas * 3600) as caladas,
           count(*) as com_resposta,
           percentile_cont(0.9) within group (order by prox.espera_s) as p90_s
      from (
        select extract(epoch from (
                 (select min(o.sent_at) from public.messages o
                   where o.organization_id = p_org and o.conversation_id = m.conversation_id
                     and o.direction = 'outbound' and o.sent_at > m.sent_at) - m.sent_at)) as espera_s
          from public.messages m
         where m.organization_id = p_org and m.direction = 'inbound'
           and m.sent_at >= p_from and m.sent_at < p_to
      ) prox
     where prox.espera_s is not null
  ),
  envios as (
    select count(*) filter (where m.sent_via = 'ai')              as por_ia,
           count(*) filter (where m.sent_via = 'automation')      as por_automacao,
           count(*) filter (where m.sent_via = 'system')          as por_integracao,
           count(*) filter (where m.sent_via = 'user')            as por_humano_no_sistema,
           count(*) filter (where m.sent_via = 'external_device') as por_humano_fora
      from public.messages m
     where m.organization_id = p_org and m.direction = 'outbound'
       and m.sent_at >= p_from and m.sent_at < p_to
  ),
  vetos as (
    select count(*) filter (where t.vetoed_gate is not null) as vetados,
           count(distinct t.job_id) as execucoes
      from public.before_send_traces t
     where t.organization_id = p_org and t.created_at >= p_from and t.created_at < p_to
  ),
  descadastros as (
    select count(*) as n from public.contacts c
     where c.organization_id = p_org and c.blocked_at is not null
       and c.blocked_at >= p_from and c.blocked_at < p_to
  ),
  pedidos_humano as (
    select count(*) as n from public.crm_lead_activities a
     where a.organization_id = p_org and a.type = 'handoff_triggered'
       and a.performed_at >= p_from and a.performed_at < p_to
  ),
  -- ─── O LAÇO DE RETORNO DA PASSAGEM (migration 0294) ──────────────────────
  -- A pergunta que mede se o briefing serviu para alguma coisa: DEPOIS de a IA
  -- passar a conversa, o cliente precisou repetir o que já tinha dito? Se o
  -- contexto chegou a quem assumiu, a repetição cai; se não chegou, ela não
  -- muda — e a feature é decoração.
  --
  -- A RÉGUA, escrita para o número não envelhecer:
  --   · limiar         = `p_repeticao_min` (0.7), o MESMO do índice de
  --                      repergunta — dois limiares para o mesmo fenômeno
  --                      fariam dois números incomparáveis na mesma tela;
  --   · janela         = 24 h depois da passagem. Mais que isso já é outra
  --                      conversa; menos deixaria de fora o atendente que
  --                      assumiu no dia seguinte;
  --   · denominador    = passagens em que o cliente VOLTOU A FALAR. Sem fala
  --                      nova não há repetição a medir, e contá-las como "não
  --                      repetiu" inflaria o número para o lado bonito. É a
  --                      mesma regra de `lib/metrics/atrito.ts`: ausência de
  --                      dado é `null`, nunca `0` — e é a razão de as DUAS
  --                      chaves saírem daqui (numerador e denominador), em vez
  --                      de uma razão já calculada.
  repeticao_pos_passagem as (
    select count(*) filter (where r.repetiu) as repetidas,
           count(*)                          as medidas
      from (
        select p.id,
               exists (
                 select 1
                   from public.messages depois
                   join public.messages antes
                     on antes.organization_id = depois.organization_id
                    and antes.conversation_id = depois.conversation_id
                    and antes.direction = 'inbound'
                    and antes.body is not null
                    and antes.sent_at < p.criado_em
                  where depois.organization_id = p.organization_id
                    and depois.conversation_id = p.conversation_id
                    and depois.direction = 'inbound'
                    and depois.body is not null
                    and depois.sent_at > p.criado_em
                    and depois.sent_at < p.criado_em + interval '24 hours'
                    and public.fn_atrito_jaccard(depois.body, antes.body) >= p_repeticao_min
               ) as repetiu
          from public.passagens_de_atendimento p
         where p.organization_id = p_org
           and p.criado_em >= p_from and p.criado_em < p_to
           and exists (
             select 1 from public.messages m
              where m.organization_id = p.organization_id
                and m.conversation_id = p.conversation_id
                and m.direction = 'inbound'
                and m.body is not null
                and m.sent_at > p.criado_em
                and m.sent_at < p.criado_em + interval '24 hours'
           )
      ) r
  ),
  eficiencia as (
    select count(*) filter (where status = 'won')  as ganhos,
           count(*) filter (
             where status = 'lost'
               -- A transferência entre funis não é perda comercial (migration 0266).
               and coalesce(lost_reason, '') <> 'moved_to_another_pipeline'
           ) as perdidos
      from public.crm_leads
     where organization_id = p_org and status in ('won', 'lost')
       and closed_at >= p_from and closed_at < p_to
  )
  select jsonb_build_object(
    'escopo', jsonb_build_object(
      'demandas',            (select count(*) from demandas_j),
      'demandas_com_caso',   (select base from insistencia),
      'demandas_abertas',    (select n from demandas_abertas),
      'de', p_from, 'ate', p_to,
      'abandono_horas', p_abandono_horas,
      'repeticao_min',  p_repeticao_min,
      'espera_horas',   p_espera_horas,
      -- Marca a régua do denominador: quem comparar dois períodos precisa saber
      -- se foram medidos sobre casos ou sobre demandas.
      'denominador', 'demandas'
    ),
    'cliente', jsonb_build_object(
      'turnos_p50',        (select percentile_cont(0.5) within group (order by n) from turnos),
      'turnos_p90',        (select percentile_cont(0.9) within group (order by n) from turnos),
      'insistencia_media', (select media  from insistencia),
      'insistencia_max',   (select maximo from insistencia),
      'pedidos_de_humano', (select n from pedidos_humano),
      'descadastros',      (select n from descadastros),
      'abandonos',         (select abandonadas   from abandono),
      'conversas_com_fala_nossa', (select com_fala_nossa from abandono),
      'reperguntas',              (select repetidas            from repeticao),
      'perguntas_com_resposta',   (select com_resposta_no_meio from repeticao),
      'esperas_caladas',          (select caladas      from espera_calada),
      'esperas_medidas',          (select com_resposta from espera_calada),
      'espera_resposta_p90_s',    (select p90_s        from espera_calada),
      -- As duas chaves do laço da passagem (0294). Numerador e denominador
      -- SEPARADOS de propósito: a razão é calculada na borda, que é onde
      -- mora a regra de devolver `null` quando o denominador é zero.
      'repeticao_pos_passagem',   (select repetidas from repeticao_pos_passagem),
      'passagens_medidas',        (select medidas   from repeticao_pos_passagem)
    ),
    'empresa', jsonb_build_object(
      'intervencoes_por_demanda', (select avg(coalesce(h.intervencoes, 0))::float8
                                     from demandas_j d left join humano h on h.case_id = d.agent_case_id),
      'espera_humana_p50_s',      (select percentile_cont(0.5) within group (order by segundos) from espera_fila),
      'espera_humana_p90_s',      (select percentile_cont(0.9) within group (order by segundos) from espera_fila),
      'retrabalho',               (select n from retrabalho),
      'vetos',                    (select vetados  from vetos),
      'execucoes_medidas',        (select execucoes from vetos),
      'envios_por_ia',            (select por_ia                from envios),
      'envios_por_automacao',     (select por_automacao         from envios),
      'envios_por_integracao',    (select por_integracao        from envios),
      'envios_humano_no_sistema', (select por_humano_no_sistema from envios),
      'envios_humano_fora',       (select por_humano_fora       from envios),
      -- O invariante 4 vira NÚMERO na tela: demanda aberta sem próximo passo é
      -- vazamento, e vazamento invisível é o que a doutrina inteira combate.
      'demandas_sem_proximo_passo', (select n from sem_proximo_passo)
    ),
    'eficiencia', jsonb_build_object(
      'ganhos',   (select ganhos   from eficiencia),
      'perdidos', (select perdidos from eficiencia)
    )
  );
$$;

revoke all     on function public.fn_atrito_metrics(uuid, timestamptz, timestamptz, int, float8, int) from public;
revoke execute on function public.fn_atrito_metrics(uuid, timestamptz, timestamptz, int, float8, int) from anon;
grant  execute on function public.fn_atrito_metrics(uuid, timestamptz, timestamptz, int, float8, int)
  to authenticated, service_role;

create or replace function public.fn_buscar_trechos_das_fontes(
  p_organization_id uuid,
  p_source_ids uuid[],
  p_embedding public.vector,
  p_k integer default 5,
  p_threshold real default 0.40,
  p_embedding_model text default null
) returns table(
  chunk_id uuid,
  knowledge_source_id uuid,
  source_name text,
  content text,
  similarity real,
  metadata jsonb
)
  language plpgsql stable security definer
  set search_path to 'public'
as $$
begin
  if auth.uid() is not null
     and not public.fn_role_at_least(p_organization_id, 'viewer') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'fn_buscar_trechos_das_fontes: caller must be an active member of the organization';
  end if;

  return query
  select
    c.id as chunk_id,
    c.knowledge_source_id,
    s.name as source_name,
    c.content,
    (1 - (c.embedding <=> p_embedding))::real as similarity,
    c.metadata
  from public.ai_chunks c
  join public.ai_knowledge_sources s
    on s.id = c.knowledge_source_id
   and s.organization_id = c.organization_id
  join public.ai_knowledge_versions v
    on v.id = c.kb_version_id
   and v.organization_id = c.organization_id
  where c.organization_id = p_organization_id
    and s.id = any(p_source_ids)
    -- 9850: not a transcript of a hidden contact's conversation. A server caller has none hidden.
    and coalesce(c.metadata->>'conversation_id', '') not in (select e::text from private.fn_conversas_escondidas() e)
    and (coalesce(c.metadata->>'conversation_id', '') = ''
         or p_organization_id not in (select o from private.fn_orgs_restritas() o)
         or exists (select 1 from public.conversations v
                     where v.organization_id = c.organization_id
                       and v.id = case when c.metadata->>'conversation_id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                                   then (c.metadata->>'conversation_id')::uuid end))
    and s.is_active
    and s.status = 'ready'
    and c.kb_version_id = s.active_kb_version_id
    and (
      p_embedding_model is null
      or v.embedding_model is null
      or v.embedding_model = p_embedding_model
    )
    and (1 - (c.embedding <=> p_embedding)) >= p_threshold
  order by c.embedding <=> p_embedding asc
  limit greatest(p_k, 0);
end $$;

-- ---- a link between rows stays inside one organization: rules and data (migration 9865) ----
do $links$ begin perform public.fn_aplicar_vinculos_da_organizacao(); end $links$;

-- A month of a recurring template is unique inside the organization.
do $month$
begin
  if exists (select 1 from pg_catalog.pg_indexes
              where schemaname = 'public' and indexname = 'financial_entries_recorrencia_competencia_idx'
                and indexdef like '%(organization_id, recurring_entry_id, entry_date)%') then
    return;
  end if;
  drop index if exists public.financial_entries_recorrencia_competencia_idx;
  create unique index financial_entries_recorrencia_competencia_idx
    on public.financial_entries (organization_id, recurring_entry_id, entry_date)
    where recurring_entry_id is not null;
end
$month$;

-- Rows stored before the rule. No row is deleted. A column that accepts null is cleared; a required one has its row
-- switched off by the state the table has, or is left for the readers to filter. Each organization gets one notice.
do $stored$
declare
  r record;
  v_row uuid;
  v_rows jsonb;
  v_done uuid[];
  v_refused jsonb; -- row id and the reason a guard gave for it
  v_new uuid[];
  v_orgs uuid[] := '{}';
  v_headers text := coalesce(current_setting('request.headers', true), '');
begin
  -- Nobody asked for these changes now: an event they emit must not send a message to a customer without approval.
  perform set_config('request.headers', '{"x-actor-operation-mode":"assisted"}', true);
  for r in
    select * from (values
      ('calendar_appointments', 'event_type_id', 'calendar_event_types', 'event_type_id = null', 'true'),
      ('calendar_appointments', 'created_by_agent_id', 'ai_agents', 'created_by_agent_id = null', 'true'),
      ('calendar_appointments', 'rescheduled_from_id', 'calendar_appointments', 'rescheduled_from_id = null', 'true'),
      ('crm_lead_activities', 'actor_agent_id', 'ai_agents', 'actor_agent_id = null', 'true'),
      -- A version that is not a draft lets go of a channel or a key only when it belongs elsewhere.
      ('ai_agent_versions', 'channel_session_id', 'channel_sessions', 'channel_session_id = null', 'true'),
      ('ai_agent_versions', 'credential_id', 'ai_provider_credentials', 'credential_id = null', 'true'),
      ('ai_agents', 'active_kb_version_id', 'ai_knowledge_versions', 'active_kb_version_id = null', 'true'),
      ('ai_chunks', 'kb_version_id', 'ai_knowledge_versions', null, null),
      ('ai_chunks', 'knowledge_source_id', 'ai_knowledge_sources', null, null),
      ('ai_faq_items', 'knowledge_source_id', 'ai_knowledge_sources', null, null),
      ('ai_knowledge_sources', 'active_kb_version_id', 'ai_knowledge_versions', 'active_kb_version_id = null', 'true'),
      ('ai_knowledge_sources', 'agent_id', 'ai_agents', 'agent_id = null', 'true'),
      ('ai_knowledge_versions', 'agent_id', 'ai_agents', 'agent_id = null', 'true'),
      ('ai_knowledge_versions', 'knowledge_source_id', 'ai_knowledge_sources', 'knowledge_source_id = null', 'true'),
      ('ai_purpose_bindings', 'credential_id', 'ai_provider_credentials', 'credential_id = null', 'true'),
      ('ai_router_members', 'router_id', 'ai_routers', null, null),
      ('ai_router_members', 'agent_id', 'ai_agents', null, null),
      ('ai_routers', 'fallback_agent_id', 'ai_agents', 'fallback_agent_id = null', 'true'),
      ('contact_field_proposals', 'proposed_by_agent_id', 'ai_agents', 'proposed_by_agent_id = null', 'true'),
      ('conversations', 'active_ai_agent_id', 'ai_agents', 'active_ai_agent_id = null', 'true'),
      ('conversations', 'current_demanda_id', 'demandas', 'current_demanda_id = null', 'true'),
      ('crm_lead_attachments', 'clonado_do_attachment_id', 'crm_lead_attachments', 'clonado_do_attachment_id = null', 'true'),
      ('crm_leads', 'lost_from_stage_id', 'crm_stages', 'lost_from_stage_id = null', 'true'),
      ('crm_leads', 'owner_agent_id', 'ai_agents', 'owner_agent_id = null, owner_kind = nullif(s.owner_kind, ''ai'')', 'true'),
      ('crm_leads', 'retomado_de_lead_id', 'crm_leads', 'retomado_de_lead_id = null', 'true'),
      ('crm_leads', 'webhook_source_id', 'webhook_sources', 'webhook_source_id = null', 'true'),
      -- Without its pipeline the goal would become the goal of the whole organization.
      ('crm_metas', 'pipeline_id', 'crm_pipelines', null, null),
      ('crm_proposal_items', 'product_id', 'catalog_products', null, null),
      ('crm_proposals', 'drafted_by_agent_id', 'ai_agents', 'drafted_by_agent_id = null', 'true'),
      ('crm_tasks', 'followup_enrollment_id', 'followup_enrollments', 'followup_enrollment_id = null', 'true'),
      ('ai_routers', 'channel_session_id', 'channel_sessions', 'is_active = false', 's.is_active'),
      ('demandas', 'agent_case_id', 'agent_cases', 'agent_case_id = null', 'true'),
      -- The row stays; its key is freed for the organization that owns the enrollment.
      ('followup_enrollment_events', 'enrollment_id', 'followup_enrollments',
       'idempotency_key = s.idempotency_key || '':organization_mismatch:'' || s.id',
       'position('':organization_mismatch:'' in s.idempotency_key) = 0'),
      ('channel_sessions', 'entry_stage_id', 'crm_stages', 'entry_stage_id = null', 'true'),
      ('followup_enrollments', 'pointer_id', 'followup_flow_pointers',
       'status = ''cancelled'', cancel_reason = ''organization_mismatch'', next_eval_at = null, claimed_until = null',
       's.status not in (''completed'', ''cancelled'', ''dead'')'),
      ('followup_enrollments', 'version_id', 'followup_flow_versions',
       'status = ''cancelled'', cancel_reason = ''organization_mismatch'', next_eval_at = null, claimed_until = null',
       's.status not in (''completed'', ''cancelled'', ''dead'')'),
      ('followup_enrollments', 'agent_id', 'ai_agents', 'agent_id = null', 'true'),
      ('followup_enrollments', 'appointment_id', 'calendar_appointments', 'appointment_id = null', 'true'),
      ('followup_flow_pointers', 'active_version_id', 'followup_flow_versions', 'active_version_id = null', 'true'),
      ('import_rows', 'company_id', 'companies', 'company_id = null', 'true'),
      ('import_rows', 'person_id', 'people', 'person_id = null', 'true'),
      ('lead_field_proposals', 'attachment_id', 'crm_lead_attachments', 'attachment_id = null', 'true'),
      ('lead_field_proposals', 'proposed_by_agent_id', 'ai_agents', 'proposed_by_agent_id = null', 'true'),
      ('meta_templates', 'channel_session_id', 'channel_sessions', 'channel_session_id = null', 'true'),
      ('phone_numbers', 'default_ai_agent_id', 'ai_agents', 'default_ai_agent_id = null', 'true'),
      ('voice_calls', 'ai_agent_id', 'ai_agents', 'ai_agent_id = null', 'true'),
      ('voice_calls', 'channel_session_id', 'channel_sessions', 'channel_session_id = null', 'true'),
      ('webhook_sources', 'default_pipeline_id', 'crm_pipelines', 'is_active = false', 's.is_active'),
      ('webhook_sources', 'default_stage_id', 'crm_stages', 'is_active = false', 's.is_active')
    ) as l(src, col, target, change, applies)
  loop
    v_done := '{}';
    v_refused := '{}';
    begin
      execute format('select jsonb_agg(jsonb_build_object(''id'', s.id, ''org'', s.organization_id, ''was'', s.%2$I))
                        from public.%1$I s join public.%3$I t on t.id = s.%2$I where t.organization_id <> s.organization_id',
                     r.src, r.col, r.target) into v_rows;
      continue when v_rows is null;
      if r.change is not null then
        begin
          execute format('with done as (update public.%I s set %s where s.id in (select (e->>''id'')::uuid from jsonb_array_elements($1) e)
                                           and %s returning s.id) select coalesce(array_agg(id), ''{}'') from done',
                         r.src, r.change, r.applies) into v_done using v_rows;
        exception
          when deadlock_detected or serialization_failure or lock_not_available or insufficient_resources or io_error then
            raise;
          when others then
            -- A guard refused one row: the others are changed one by one, and that one is reported as it was.
            for v_row in select (e->>'id')::uuid from jsonb_array_elements(v_rows) e loop
              begin
                execute format('update public.%I s set %s where s.id = $1 and %s returning s.id', r.src, r.change, r.applies)
                  into v_row using v_row;
                v_done := v_done || v_row;
              exception
                when deadlock_detected or serialization_failure or lock_not_available or insufficient_resources or io_error then
                  raise;
                when others then
                  v_refused := v_refused || jsonb_build_object(v_row, sqlstate);
              end;
            end loop;
            if v_refused <> '{}' then
              perform set_config('arcanex.saltadas', concat_ws(',', nullif(current_setting('arcanex.saltadas', true), ''),
                '9865 ' || r.src || '.' || r.col || ' (' || (select string_agg(distinct value, '/' order by value) from jsonb_each_text(v_refused)) || ')'), true);
              raise warning '9865: some rows of %.% not changed (%)', r.src, r.col, v_refused;
            end if;
        end;
      end if;

      with logged as (
        insert into public.api_audit_log (organization_id, action, resource_type, bypassed_rls, metadata)
        select (e->>'org')::uuid, 'organization_link.mismatch_found', r.src, true,
               jsonb_strip_nulls(jsonb_build_object('migration', '9865', 'link', r.src || '.' || r.col, 'changed', x.changed,
                 'rows', jsonb_agg(e - 'org' || jsonb_build_object('refused', v_refused->>(e->>'id')))))
          from jsonb_array_elements(v_rows) e
          left join unnest(v_done) d on d = (e->>'id')::uuid
          cross join lateral (select d is not null as changed) x
         -- A changed row is always recorded; one that stays as it was is recorded once.
         where x.changed or not exists (
                 select 1 from public.api_audit_log a
                  where a.organization_id = (e->>'org')::uuid
                    and a.action = 'organization_link.mismatch_found' and a.metadata->>'link' = r.src || '.' || r.col
                    and a.metadata->'rows' @> jsonb_build_array(jsonb_build_object('id', e->>'id')))
         group by e->>'org', x.changed
        returning organization_id
      )
      select coalesce(array_agg(organization_id), '{}') into v_new from logged;
      v_orgs := v_orgs || v_new;
    exception
      when deadlock_detected or serialization_failure or lock_not_available or insufficient_resources or io_error then
        raise;
      when others then
        raise warning '9865: %.% not checked (%)', r.src, r.col, sqlstate;
        perform set_config('arcanex.saltadas', concat_ws(',', nullif(current_setting('arcanex.saltadas', true), ''),
          '9865 ' || r.src || '.' || r.col || ' (' || sqlstate || ')'), true);
    end;
  end loop;
  perform set_config('request.headers', v_headers, true);

  insert into public.agent_inbox_items (organization_id, kind, severity, title, body)
  select o.id, 'other', 'warn', w.title, w.body
    from public.organizations o
    join (values
      ('en', 'Records need review',
       'Some records pointed to information that does not belong to this organization. For safety, those links were removed or switched off where possible. Review your agents, flows, forms and appointments. The audit log lists the records.'),
      ('pt', 'Há registros para rever',
       'Alguns registros apontavam para informação que não é desta organização. Por segurança, essas ligações foram removidas ou desativadas quando possível. Reveja agentes, fluxos, formulários e agendamentos. O registro de auditoria lista os itens.'),
      ('es', 'Hay registros por revisar',
       'Algunos registros apuntaban a información que no pertenece a esta organización. Por seguridad, esos vínculos se quitaron o desactivaron cuando fue posible. Revisa agentes, flujos, formularios y citas. El registro de auditoría muestra la lista.'),
      ('pt-PT', 'Há registos para rever',
       'Alguns registos apontavam para informação que não é desta organização. Por segurança, essas ligações foram removidas ou desativadas quando possível. Reveja agentes, fluxos, formulários e marcações. O registo de auditoria lista os itens.'),
      ('fr', 'Des enregistrements sont à vérifier',
       'Certains enregistrements pointaient vers des informations qui n''appartiennent pas à cette organisation. Par sécurité, ces liens ont été supprimés ou désactivés lorsque c''était possible. Vérifiez vos agents, flux, formulaires et rendez-vous. Le journal d''audit en donne la liste.'),
      ('uk', 'Є записи, які потрібно перевірити',
       'Деякі записи посилалися на інформацію, що не належить цій організації. З міркувань безпеки ці зв''язки видалено або вимкнено, де це було можливо. Перевірте агентів, сценарії, форми та зустрічі. Перелік є в журналі аудиту.'),
      ('tr', 'Gözden geçirilmesi gereken kayıtlar var',
       'Bazı kayıtlar bu kuruluşa ait olmayan bilgilere bağlıydı. Güvenlik için bu bağlantılar mümkün olduğunda kaldırıldı veya devre dışı bırakıldı. Temsilcileri, akışları, formları ve randevuları gözden geçirin. Liste denetim kaydındadır.'),
      ('zh', '有记录需要复查',
       '部分记录指向了不属于本组织的信息。出于安全原因，这些关联已尽可能移除或停用。请复查智能体、流程、表单和预约。审计日志中列有这些记录。'),
      ('nl', 'Er zijn gegevens om te controleren',
       'Sommige gegevens verwezen naar informatie die niet bij deze organisatie hoort. Om veiligheidsredenen zijn die koppelingen waar mogelijk verwijderd of uitgeschakeld. Controleer agents, flows, formulieren en afspraken. Het auditlogboek toont de lijst.')) as w(lang, title, body)
      on w.lang = case when o.locale = 'pt-PT' then o.locale
                     when split_part(o.locale, '-', 1) in ('pt', 'es', 'fr', 'tr', 'uk', 'zh', 'nl')
                          then split_part(o.locale, '-', 1) else 'en' end
   where o.id = any (v_orgs)
  on conflict do nothing;
end
$stored$;

-- Financial rows are not changed. The administrator of each organization is told what to review, with its own ids
-- and dates only.
do $money$
declare
  v_link record;
  v_orgs uuid[] := '{}';
begin
  create temp table if not exists fn_9865_review (organization_id uuid, part text, ref text, day date) on commit drop;
  delete from pg_temp.fn_9865_review;

  for v_link in
    select l.src, l.col, l.target from (values
      ('financial_entries', 'account_id', 'financial_accounts'),
      ('financial_entries', 'account_plan_id', 'account_plans'),
      ('financial_entries', 'recurring_entry_id', 'recurring_entries'),
      ('financial_entries', 'reverses_entry_id', 'financial_entries'),
      ('financial_entries', 'sale_id', 'sales'),
      ('recurring_entries', 'account_id', 'financial_accounts'),
      ('recurring_entries', 'account_plan_id', 'account_plans'),
      ('payment_methods', 'account_id', 'financial_accounts'),
      ('sales', 'appointment_id', 'calendar_appointments'),
      ('sales', 'contact_id', 'contacts'),
      ('sales', 'payment_method_id', 'payment_methods'),
      ('sale_items', 'sale_id', 'sales'),
      ('sale_items', 'event_type_id', 'calendar_event_types'),
      ('commissions', 'sale_item_id', 'sale_items'),
      ('commission_rules', 'event_type_id', 'calendar_event_types'),
      ('loyalty_ledger', 'contact_id', 'contacts'),
      ('loyalty_ledger', 'sale_id', 'sales'),
      ('loyalty_ledger', 'sale_item_id', 'sale_items'),
      ('honorarios_contratos', 'lead_id', 'crm_leads'),
      ('honorarios_parcelas', 'contrato_id', 'honorarios_contratos'),
      ('honorarios_parcelas', 'financial_entry_id', 'financial_entries')
    ) as l(src, col, target)
    where to_regclass('public.' || l.src) is not null and to_regclass('public.' || l.target) is not null
  loop
    begin
      execute format(
        'insert into pg_temp.fn_9865_review
         select s.organization_id, %L, %s, %s from public.%I s join public.%I t on t.id = s.%I
          where t.organization_id <> s.organization_id',
        case v_link.src when 'financial_entries' then 'entry' else 'other' end,
        case v_link.src when 'financial_entries' then 's.id::text' else quote_literal(v_link.src || '.' || v_link.col || ' ') || ' || s.id' end,
        case v_link.src when 'financial_entries' then 's.entry_date' else 'null::date' end,
        v_link.src, v_link.target, v_link.col);
    exception when syntax_error_or_access_rule_violation then -- a broken module: the other links are still checked
      -- Named once, however many of its links fail.
      perform set_config('arcanex.saltadas', concat_ws(',', nullif(current_setting('arcanex.saltadas', true), ''), '9865 ' || v_link.src || ' (' || sqlstate || ')'), true)
        where position('9865 ' || v_link.src || ' (' || sqlstate || ')' in coalesce(current_setting('arcanex.saltadas', true), '')) = 0;
      raise warning 'data repair skipped: 9865 % (%)', v_link.src, sqlstate;
    end;
  end loop;

  if to_regclass('public.sales') is not null then
    begin
      insert into pg_temp.fn_9865_review
      select s.organization_id, 'sale', s.number::text, s.reversed_at::date
        from public.sales s
       where s.reversed_at is not null
         and ((s.total_cents > 0 and not exists (select 1 from public.financial_entries e
                      where e.sale_id = s.id and e.organization_id = s.organization_id and e.origin = 'sale'))
           or exists (select 1 from public.financial_entries e
                      where e.sale_id = s.id and e.organization_id = s.organization_id and e.origin = 'sale'
                        and not exists (select 1 from public.financial_entries r
                                         where r.organization_id = e.organization_id and r.reverses_entry_id = e.id
                                           and r.direction <> e.direction and r.amount_cents = e.amount_cents
                                           and r.currency = e.currency and r.account_id = e.account_id and r.status = 'paid')));
    exception when syntax_error_or_access_rule_violation then -- a broken module: what was found above is still told
      perform set_config('arcanex.saltadas', concat_ws(',', nullif(current_setting('arcanex.saltadas', true), ''), '9865 sales (' || sqlstate || ')'), true)
        where position('9865 sales (' || sqlstate || ')' in coalesce(current_setting('arcanex.saltadas', true), '')) = 0;
      raise warning 'data repair skipped: 9865 sales (%)', sqlstate;
    end;
  end if;

  with found as (
    select organization_id, jsonb_agg(jsonb_build_object('type', part, 'ref', ref, 'date', day) order by part, day, ref) as items
      from (select distinct * from pg_temp.fn_9865_review) d group by organization_id
  ), logged as (
    insert into public.api_audit_log (organization_id, action, resource_type, bypassed_rls, metadata)
    select f.organization_id, 'organization_link.mismatch_found', 'financial_entries', true,
           jsonb_build_object('migration', '9865', 'link', 'financial', 'rows', f.items)
      from found f
     where not exists (select 1 from public.api_audit_log a
                        where a.organization_id = f.organization_id
                          and a.action = 'organization_link.mismatch_found' and a.metadata->>'link' = 'financial'
                          and a.metadata->'rows' @> f.items)
    returning organization_id
  )
  select coalesce(array_agg(organization_id), '{}') into v_orgs from logged;

  -- The notice shows the first 20 of each kind; the audit row has them all.
  insert into public.agent_inbox_items (organization_id, kind, severity, title, ref_kind, ref_id, body)
  select o.id, 'other', 'critical', w.title, 'money_repair', o.id,
         w.body
           || coalesce(E'\n' || w.entries || (
                select string_agg(x.ref || ' (' || x.day || ')', ', ' order by x.day, x.ref)
                       || case when max(x.total) > 20 then ' +' || (max(x.total) - 20) else '' end
                  from (select ref, day, count(*) over () as total from pg_temp.fn_9865_review
                         where organization_id = o.id and part = 'entry' group by ref, day order by day, ref limit 20) x), '')
           || coalesce(E'\n' || w.sales || (
                select string_agg('#' || x.ref || ' (' || x.day || ')', ', ' order by x.day, x.ref)
                       || case when max(x.total) > 20 then ' +' || (max(x.total) - 20) else '' end
                  from (select ref, day, count(*) over () as total from pg_temp.fn_9865_review
                         where organization_id = o.id and part = 'sale' order by day, ref limit 20) x), '')
           || coalesce(E'\n' || w.other || (
                select nullif(count(*), 0) from pg_temp.fn_9865_review
                 where organization_id = o.id and part = 'other'), '')
    from public.organizations o
    join (values
      ('en', 'Financial records need review',
       'No amount was changed. Ask an administrator to check these records.',
       'Entries (date): ', 'Sales marked as reversed with no matching money out in the till. For each one, check whether the customer got the money back and whether the till has an outgoing entry of the same amount (number, date): ',
       'Other financial records, listed in the audit log: '),
      ('pt', 'Há lançamentos financeiros para rever',
       'Nenhum valor foi alterado. Peça a um administrador que confira estes itens.',
       'Lançamentos (data): ', 'Comandas marcadas como estornadas sem a saída correspondente no caixa. Em cada uma, confira se o dinheiro foi devolvido ao cliente e se o caixa tem uma saída do mesmo valor (número, data): ',
       'Outros registros financeiros, listados no registro de auditoria: '),
      ('es', 'Hay movimientos financieros por revisar',
       'No se cambió ningún importe. Pide a un administrador que revise estos registros.',
       'Movimientos (fecha): ', 'Ventas marcadas como revertidas sin la salida correspondiente en la caja. En cada una, comprueba si se devolvió el dinero al cliente y si la caja tiene una salida del mismo importe (número, fecha): ',
       'Otros registros financieros, listados en el registro de auditoría: '),
      ('pt-PT', 'Há lançamentos financeiros para rever',
       'Nenhum valor foi alterado. Peça a um administrador que confira estes itens.',
       'Lançamentos (data): ', 'Comandas marcadas como estornadas sem a saída correspondente na caixa. Em cada uma, confira se o dinheiro foi devolvido ao cliente e se a caixa tem uma saída do mesmo valor (número, data): ',
       'Outros registos financeiros, listados no registo de auditoria: '),
      ('fr', 'Des écritures financières sont à vérifier',
       'Aucun montant n''a été modifié. Demandez à un administrateur de vérifier ces éléments.',
       'Écritures (date) : ', 'Ventes marquées comme annulées sans sortie correspondante en caisse. Pour chacune, vérifiez si le client a été remboursé et si la caisse comporte une sortie du même montant (numéro, date) : ',
       'Autres enregistrements financiers, listés dans le journal d''audit : '),
      ('uk', 'Є фінансові записи, які потрібно перевірити',
       'Жодну суму не змінено. Попросіть адміністратора перевірити ці записи.',
       'Операції (дата): ', 'Продажі, позначені як сторновані, без відповідної видачі з каси. Для кожного перевірте, чи повернуто гроші клієнту і чи є в касі видача на ту саму суму (номер, дата): ',
       'Інші фінансові записи, перелічені в журналі аудиту: '),
      ('tr', 'Gözden geçirilmesi gereken finans kayıtları var',
       'Hiçbir tutar değiştirilmedi. Bir yöneticiden bu kayıtları kontrol etmesini isteyin.',
       'Hareketler (tarih): ', 'İade edildi olarak işaretlenen ama kasada karşılık gelen çıkışı olmayan satışlar. Her biri için paranın müşteriye iade edilip edilmediğini ve kasada aynı tutarda bir çıkış olup olmadığını kontrol edin (numara, tarih): ',
       'Denetim kaydında listelenen diğer finans kayıtları: '),
      ('zh', '有财务记录需要复查',
       '金额未作任何更改。请管理员核对以下记录。',
       '账目（日期）：', '标记为已冲销但钱箱中没有对应支出的销售单。请逐一核对款项是否已退还客户，以及钱箱中是否有相同金额的支出（编号，日期）：',
       '审计日志中列出的其他财务记录：'),
      ('nl', 'Er zijn financiële gegevens om te controleren',
       'Er is geen bedrag gewijzigd. Vraag een beheerder deze gegevens te controleren.',
       'Boekingen (datum): ', 'Verkopen die als teruggedraaid zijn gemarkeerd zonder bijbehorende uitgave in de kassa. Controleer per verkoop of het geld aan de klant is terugbetaald en of de kassa een uitgave van hetzelfde bedrag heeft (nummer, datum): ',
       'Andere financiële gegevens, te vinden in het auditlogboek: ')) as w(lang, title, body, entries, sales, other)
      on w.lang = case when o.locale = 'pt-PT' then o.locale
                     when split_part(o.locale, '-', 1) in ('pt', 'es', 'fr', 'tr', 'uk', 'zh', 'nl')
                          then split_part(o.locale, '-', 1) else 'en' end
   where o.id = any (v_orgs)
  on conflict do nothing;
  drop table pg_temp.fn_9865_review;
exception when syntax_error_or_access_rule_violation then -- a broken module: the update goes on and says so
  perform set_config('arcanex.saltadas', concat_ws(',', nullif(current_setting('arcanex.saltadas', true), ''), '9865 financial (' || sqlstate || ')'), true);
  raise warning 'data repair skipped: 9865 financial (%)', sqlstate;
end
$money$;
