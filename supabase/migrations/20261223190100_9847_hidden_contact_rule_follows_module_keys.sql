-- 9847 - the hidden-contact rule: keys born later, notices and events, creating, and no write rule on read-only tables
-- manifest: **"Hide other sellers' contacts" now also covers notices, events, module tables and creating.** A restricted seller no longer reads inbox notices or events that point at a hidden contact's records, nor sale entries in installs with the finance module, and can no longer create a deal, conversation, task or appointment on a hidden contact. Updating fixes an install that already has the module. With the option off nothing changes.

-- Companies where the caller is restricted. Empty: option off, manager, admin, platform, server.
create or replace function private.fn_orgs_restritas()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select s.organization_id from public.fn_contact_scope() s where not s.org_wide_read and not (select public.fn_is_platform_admin())
$$;
revoke all on function private.fn_orgs_restritas() from public, anon;
grant execute on function private.fn_orgs_restritas() to authenticated, service_role;

-- What each value of `ref_kind`, `entity_kind` and `target_kind` points at. `*`: any record with a contact. Null: it
-- never names a client. A value missing here is hidden from a restricted seller, and
-- tests/invariants/tipo-de-referencia-tem-regra.test.ts fails when the code writes one.
create or replace function private.fn_tipos_de_referencia()
returns table (tipo text, alvo text) language sql immutable set search_path = '' as $$
  values
    ('contact', 'contacts'), ('lead', 'crm_leads'), ('crm_lead', 'crm_leads'),
    ('conversation', 'conversations'), ('conversation_note', '*'), ('opt_out_review', 'conversations'),
    ('appointment', 'calendar_appointments'), ('calendar_appointment', 'calendar_appointments'),
    ('agenda_reminder_sender', 'calendar_appointments'),
    ('proposal', 'crm_proposals'), ('agent_case', 'agent_cases'), ('task', 'crm_tasks'), ('crm_task', 'crm_tasks'),
    ('followup_enrollment', 'followup_enrollments'), ('demanda', 'demandas'), ('voice_call', 'voice_calls'),
    ('message', 'messages'), ('order', 'orders'), ('lgpd_request', 'lgpd_requests'),
    ('automation_rule_run', 'automation_rule_runs'), ('ai_agent_run', 'ai_agent_runs'), ('job_queue', 'job_queue'), ('job', 'job_queue'), ('meta_ctwa_click', 'meta_ctwa_click_dispatches'),
    ('hotelaria_reserva', 'hotelaria_reservas'), ('agent_inbox_item', '*'),
    ('jailbreak_escalation', '*'), ('lgpd_escalation', '*'), ('money_repair', '*'),
    ('organization', null), ('user', null), ('channel_session', null), ('number_health', null), ('numero_mudo', null),
    ('janela_de_envio_fechada', null), ('ai_agent', null), ('ai_budget', null), ('ai_provider_credential', null),
    ('ai_knowledge_source', null), ('cache_hit_ratio', null), ('plano', null), ('followup_flow', null),
    ('catalog_feed_source', null), ('catalog_feed_price', null), ('hotelaria_propriedade', null), ('incident', null),
    ('nuvemshop_integration', null), ('nuvemshop_webhook', null), ('yampi_webhook', null),
    ('loja_integrada_webhook', null), ('external', null)
$$;

-- "this column is not one of the hidden records of that kind".
create or replace function private.fn_fora_dos_escondidos(p_coluna text, p_alvo text)
returns text language sql immutable set search_path = '' as $$
  select string_agg(format('%I not in (select e from %s e)', p_coluna, f.fonte), ' and ' order by f.ordem)
    from unnest(case p_alvo
      when 'contacts' then array['private.fn_contactos_escondidos()']
      when 'crm_leads' then array['private.fn_negocios_escondidos()']
      when 'conversations' then array['private.fn_conversas_escondidas()']
      when '*' then array['private.fn_contactos_escondidos()', 'private.fn_negocios_escondidos()',
                          'private.fn_conversas_escondidas()', 'private.fn_ids_escondidos(''calendar_appointments'')']
      else array[format('private.fn_ids_escondidos(%L)', p_alvo)] end) with ordinality as f(fonte, ordem)
$$;

-- The condition a row of this table has to meet. Null: the table does not hang from a contact.
-- `p_com_o_proprio`: what is the caller's own stays visible; it does not let them create a new one.
create or replace function private.fn_ligacoes_do_contacto(p_tabela text)
returns text language sql stable set search_path = '' as $$
  with partes as (
    select d.coluna, d.alvo,
           case
             when d.alvo <> '*' or k.attname is null then
               format('(%I is null or (%s))', d.coluna, private.fn_fora_dos_escondidos(d.coluna, d.alvo))
             -- A generic column: the kind says where it points. An unknown kind is hidden, in restricted companies only.
             else format('(%I is null or organization_id not in (select o from private.fn_orgs_restritas() o) or case %s else false end)',
               d.coluna,
               (select string_agg(format('when %I in (%s) then %s', k.attname, t.tipos,
                         coalesce(private.fn_fora_dos_escondidos(d.coluna, t.alvo), 'true')), ' ' order by t.alvo)
                  from (select r.alvo, string_agg(quote_literal(r.tipo), ', ' order by r.tipo) as tipos
                          from private.fn_tipos_de_referencia() r group by r.alvo) t))
           end as parte
      from private.fn_pendentes_do_contacto() d
      left join pg_catalog.pg_attribute k
        on k.attrelid = format('public.%I', d.tabela)::regclass and not k.attisdropped
       and k.attname = case d.coluna when 'ref_id' then 'ref_kind' when 'entity_id' then 'entity_kind'
                                     when 'target_id' then 'target_kind' end
     where d.tabela = p_tabela
  ), no_payload as (
    -- An event may name the contact only inside its payload. Compared as text: a payload is free-form.
    select c.campo as coluna, '' as alvo,
           format('coalesce(payload ->> %L, '''') not in (select e::text from %s e)', c.campo, c.fonte) as parte
      from (values ('contact_id', 'private.fn_contactos_escondidos()'), ('lead_id', 'private.fn_negocios_escondidos()'),
                   ('conversation_id', 'private.fn_conversas_escondidas()')) c(campo, fonte)
     where p_tabela = 'event_log'
  ), g as (
    select string_agg(parte, ' and ' order by coluna, alvo) as regra
      from (select coluna, alvo, parte from partes union all select coluna, alvo, parte from no_payload) x
  )
  -- Asked once per statement: nobody restricted, nothing else is evaluated.
  select '(select not exists (select 1 from private.fn_orgs_restritas())) or (' || g.regra || ')' from g where g.regra is not null
$$;

-- The same condition, plus what is the caller's own: it stays visible, but does not let them create a new one.
create or replace function private.fn_regra_do_contacto(p_tabela text)
returns text language sql stable set search_path = '' as $$
  select case p_tabela
           when 'crm_tasks' then 'assigned_to = (select auth.uid()) or ' || r
           when 'calendar_appointments' then
             'owner_user_id = (select auth.uid()) or id in (select m from private.fn_compromissos_meus() m) or ' || r
           else r end
    from private.fn_ligacoes_do_contacto(p_tabela) r
$$;
revoke all on function private.fn_pendentes_do_contacto(), private.fn_regra_do_contacto(text), private.fn_ligacoes_do_contacto(text),
  private.fn_tipos_de_referencia(), private.fn_fora_dos_escondidos(text, text) from public, anon, authenticated;

-- Read always; change, delete and create only where a session has a permissive policy to do so (a table only the
-- server writes keeps having no write policy at all). Creating is checked on the four records that would give the
-- caller a view of the contact or a hold on it. Runs again after a module creates a table or a key.
create or replace function public.fn_aplicar_contacto_escondido() returns void
language plpgsql set search_path = public as $$
declare t record; v_cmd text;
begin
  for t in
    select d.tabela
      from (select distinct p.tabela from private.fn_pendentes_do_contacto() p) d
      join pg_class c on c.relname = d.tabela and c.relnamespace = 'public'::regnamespace and c.relrowsecurity
     where has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'insert')
        or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete')
  loop
    foreach v_cmd in array array['select', 'insert', 'update', 'delete'] loop
      execute format('drop policy if exists contacto_escondido_%s on public.%I', v_cmd, t.tabela);
      continue when v_cmd <> 'select' and not exists (
        select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.tabela and p.permissive = 'PERMISSIVE'
           and p.cmd in (upper(v_cmd), 'ALL') and p.roles && array['public', 'authenticated']::name[]);
      continue when v_cmd = 'insert' and t.tabela not in ('crm_leads', 'conversations', 'crm_tasks', 'calendar_appointments');
      execute format('create policy contacto_escondido_%s on public.%I as restrictive for %s to authenticated %s (%s)',
        v_cmd, t.tabela, v_cmd, case v_cmd when 'insert' then 'with check' else 'using' end,
        case v_cmd when 'insert' then private.fn_ligacoes_do_contacto(t.tabela)
                                              else private.fn_regra_do_contacto(t.tabela) end);
    end loop;
  end loop;
end $$;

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

create or replace function public.fn_passagem_devolvida(
  p_organization_id uuid,
  p_conversation_id uuid
) returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_fechadas integer;
begin
  -- Mesmo padrão de `fn_conversation_assign`: quando há sessão, ela precisa ser
  -- de um membro `agent`+ da organização. Sem sessão (worker com service key) a
  -- checagem não se aplica — quem tem a chave já tem tudo.
  if auth.uid() is not null
     and not public.fn_role_at_least(p_organization_id, 'agent') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'caller must be an active agent+ member of the organization';
  end if;

  update public.passagens_de_atendimento
     set reconhecido_em = now()
   where organization_id = p_organization_id
     and conversation_id = p_conversation_id
     and conversation_id not in (select e from private.fn_conversas_escondidas() e) -- 9847: not a hidden contact's
     and reconhecido_em is null;
  get diagnostics v_fechadas = row_count;

  update public.agent_inbox_items
     set status = 'resolved',
         resolved_at = now()
   where organization_id = p_organization_id
     and kind = 'handoff'
     and ref_kind = 'conversation'
     and ref_id = p_conversation_id
     and status = 'open';

  return v_fechadas;
end;
$$;

create or replace function public.fn_sessao_ve_a_entidade(p_org uuid, p_id uuid)
returns boolean language sql stable security definer set search_path = public as $ve$
  select p_id is null or not (
    -- 9847: a proposal or appointment on a hidden contact.
    p_id in (select e from private.fn_ids_escondidos('crm_proposals') e)
    or p_id in (select e from private.fn_ids_escondidos('calendar_appointments') e)
    or
    exists (select 1 from public.crm_leads l where l.organization_id = p_org and l.id = p_id
               and not public.fn_can_view_lead(l.organization_id, l.owner_user_id))
    or exists (select 1 from public.conversations c where c.organization_id = p_org and c.id = p_id
               and not public.fn_sessao_ve_a_conversa(c))
    or exists (select 1 from public.messages m join public.conversations c on c.id = m.conversation_id
               where m.organization_id = p_org and m.id = p_id and not public.fn_sessao_ve_a_conversa(c))
    or exists (select 1 from public.calendar_appointments a where a.organization_id = p_org and a.id = p_id
               and not (public.fn_can_view_appointment(a.organization_id, a.owner_user_id)
                        or (a.organization_id in (select public.fn_user_org_ids())
                            and public.fn_colegas_podem_mexer_na_agenda(a.organization_id))))
    -- The contact read policy, which only narrows with "hide other sellers' contacts". CASE: the per-contact
    -- helper raises for a non member, so it is asked last.
    or exists (select 1 from public.contacts k where k.organization_id = p_org and k.id = p_id
               and not case
                 when public.fn_is_platform_admin() then true
                 when p_org in (select s.organization_id from public.fn_contact_scope() s where s.org_wide_read) then true
                 when p_org not in (select s.organization_id from public.fn_contact_scope() s) then false
                 else coalesce(k.created_by_user_id = auth.uid(), false)
                      or public.fn_contact_visivel_por_dono(k.organization_id, k.id, k.created_by_user_id) end)
  );
$ve$;

select public.fn_aplicar_contacto_escondido();

notify pgrst, 'reload schema';
