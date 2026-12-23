-- manifest: **Every session write on an organization table follows a declared role.** Restrictive policies `papel_minimo_*` come from one list; a viewer keeps writing only its own push subscription; anon loses every table and sequence privilege; extension tables become server-only.
--
-- A restrictive policy adds to the existing ones: it never opens anything. Reads pay nothing, and the service role
-- and `security definer` functions do not go through it. Mirrored in the `supabase/baseline.sql` appendix.

-- 0. Organizations where the caller holds at least this role. Set-based, so it is evaluated ONCE per statement:
--    `fn_role_at_least(organization_id, ..)` in a policy costs about 0.35 ms per row and per evaluation.
create or replace function public.fn_orgs_com_papel(p_min text) returns setof uuid
language sql stable security definer set search_path = public as $$
  select o from public.fn_user_org_ids() as o where public.fn_role_at_least(o, p_min)
$$;
revoke execute on function public.fn_orgs_com_papel(text) from public, anon;
grant execute on function public.fn_orgs_com_papel(text) to authenticated, service_role;

-- 1. One role per command, written as a RESTRICTIVE policy (the 9788 shape): it can only tighten.
create or replace function public.fn_definir_papel_minimo(
  p_tabela text, p_inserir text, p_alterar text, p_apagar text, p_por_omissao boolean default false
) returns void language plpgsql set search_path = public as $$
declare
  v_rel oid := to_regclass(format('public.%I', p_tabela));
  v_nome text; v_papel text; v_expr text; v_canonica text; v_cmd text; v_atual text;
begin
  if v_rel is null then return; end if;           -- optional module not installed
  foreach v_cmd in array array['insert','update','delete'] loop
    v_papel := case v_cmd when 'insert' then p_inserir when 'update' then p_alterar else p_apagar end;
    if v_papel not in ('viewer','agent','manager','admin','plataforma','ninguem') then
      raise exception 'papel_minimo_invalido: %.% = %', p_tabela, v_cmd, v_papel;
    end if;
    v_expr := case v_papel
      when 'ninguem' then 'false'
      when 'plataforma' then '(select public.fn_is_platform_admin_full())'
      else format('organization_id in (select public.fn_orgs_com_papel(%L)) or (select public.fn_is_platform_admin_full())', v_papel) end;
    v_canonica := case v_papel
      when 'ninguem' then 'false'
      when 'plataforma' then '( SELECT fn_is_platform_admin_full() AS fn_is_platform_admin_full)'
      else format('((organization_id IN ( SELECT fn_orgs_com_papel(%L::text) AS fn_orgs_com_papel)) OR ( SELECT fn_is_platform_admin_full() AS fn_is_platform_admin_full))', v_papel) end;
    v_nome := case when p_por_omissao then 'papel_minimo_omissao_' else 'papel_minimo_' end || v_cmd;
    -- Already identical: do not recreate, so re-applying takes no table lock.
    select pg_get_expr(coalesce(polwithcheck, polqual), polrelid) into v_atual
      from pg_policy where polrelid = v_rel and polname = v_nome and not polpermissive;
    if v_atual is distinct from v_canonica then
      if v_atual is not null then
        execute format('drop policy %I on public.%I', v_nome, p_tabela);
      end if;
      execute format('create policy %I on public.%I as restrictive for %s to authenticated %s', v_nome, p_tabela, v_cmd,
        case v_cmd when 'insert' then format('with check (%s)', v_expr)
                   when 'update' then format('using (%1$s) with check (%1$s)', v_expr)
                   else format('using (%s)', v_expr) end);
    end if;
    if not p_por_omissao and exists (select 1 from pg_policy where polrelid = v_rel
                                      and polname = 'papel_minimo_omissao_' || v_cmd) then
      execute format('drop policy %I on public.%I', 'papel_minimo_omissao_' || v_cmd, p_tabela);
    end if;
  end loop;
end $$;

-- 2. The list: table, role to insert, update and delete. `ninguem` = no session write at all.
create or replace function public.fn_papeis_minimos_declarados()
returns table (tabela text, inserir text, alterar text, apagar text) language sql immutable set search_path = public as $$
  select unnest(array[
    'ai_agent_runs', 'ai_invocations', 'ai_router_decisions', 'api_audit_log', 'automation_rule_runs',
    'before_send_traces', 'calendar_external_events', 'channel_comments', 'channel_knobs',
    'channel_session_health', 'channel_session_warmup', 'commissions', 'disclosure_template_pointers',
    'disclosure_template_versions', 'event_log', 'flywheel_distiller_proposals', 'flywheel_judge_verdicts',
    'judge_alignment_pool', 'lead_notes', 'lead_state_transitions', 'llm_calls', 'metrics',
    'nuvemshop_products', 'orders', 'org_memory_entries', 'org_memory_pointers', 'org_memory_versions',
    'outbound_copies', 'pacing_ledger', 'playbook_pointers', 'playbook_versions', 'promise_table_pointers',
    'promise_table_versions', 'reentry_knob_pointers', 'reentry_knob_versions',
    'reentry_template_pointers', 'reentry_template_versions', 'send_ledger', 'skill_activations',
    'skill_pointers', 'skill_versions', 'webhook_events_log'
  ]), 'ninguem', 'ninguem', 'ninguem'
  union all
  select unnest(array[
    'account_plans', 'ai_faq_items', 'ai_knowledge_sources', 'automation_rules', 'calendar_event_types',
    'catalog_feed_sources', 'catalog_product_presentations', 'catalog_products', 'crm_pipelines',
    'crm_stages', 'financial_accounts', 'followup_enrollments', 'followup_flow_pointers',
    'honorarios_contratos', 'honorarios_parcelas', 'merge_queue', 'message_template_groups',
    'payment_methods', 'proposal_templates', 'recurring_entries', 'tenant_integrations', 'webhook_sources'
  ]), 'manager', 'manager', 'manager'
  union all
  select unnest(array[
    'ai_agent_version_channels', 'ai_agent_versions', 'ai_agents', 'ai_chunks', 'ai_knowledge_versions',
    'ai_provider_credentials', 'ai_purpose_bindings', 'ai_router_members', 'ai_routers', 'api_tokens',
    'channel_sessions', 'external_db_connections', 'org_guardrail_layers', 'org_voice_calls',
    'team_invites', 'user_organizations', 'voip_trunk_settings'
  ]), 'admin', 'admin', 'admin'
  union all
  select unnest(array[
    'attendant_availability', 'calendar_appointments', 'calendar_availability_exceptions',
    'contact_identities', 'contact_phones', 'conversation_notes', 'conversations', 'crm_lead_attachments',
    'crm_lead_links', 'crm_leads', 'crm_proposal_items', 'crm_tasks', 'financial_entries',
    'lead_field_proposals', 'message_templates', 'sale_items', 'voice_calls'
  ]), 'agent', 'agent', 'agent'
  union all
  select unnest(array[
    'companies', 'company_people', 'crm_proposals', 'import_batches', 'import_rows', 'people'
  ]), 'agent', 'agent', 'manager'
  union all
  select unnest(array[
    'agent_inbox_items', 'conversation_drafts', 'cron_jobs', 'idempotency_keys', 'sales'
  ]), 'agent', 'agent', 'ninguem'
  union all
  select unnest(array[
    'calendar_locations', 'crm_lead_activities', 'knowledge_searches', 'lead_checkpoints',
    'loyalty_ledger'
  ]), 'agent', 'ninguem', 'ninguem'
  union all
  select unnest(array[
    'commission_rules', 'crm_metas', 'phone_numbers'
  ]), 'manager', 'manager', 'ninguem'
  union all
  select unnest(array[
    'followup_enrollment_events'
  ]), 'manager', 'ninguem', 'ninguem'
  union all
  select unnest(array[
    'followup_flow_versions'
  ]), 'ninguem', 'ninguem', 'manager'
  union all
  select unnest(array[
    'incidents'
  ]), 'plataforma', 'plataforma', 'plataforma'
  union all
  select unnest(array[
    'lead_state'
  ]), 'ninguem', 'agent', 'ninguem'
  union all
  select unnest(array[
    'push_subscriptions'
  ]), 'viewer', 'viewer', 'viewer'
$$;

-- 3. The general rule: listed -> listed role; own policies already there (9788) -> kept; anything else -> `agent`
--    under the name `papel_minimo_omissao_*`, which the fence test rejects until someone decides.
create or replace function public.fn_aplicar_papel_minimo() returns void
language plpgsql set search_path = public as $$
declare r record;
begin
  for r in
    select c.oid, c.relname, d.inserir, d.alterar, d.apagar
      from pg_class c
      left join public.fn_papeis_minimos_declarados() d on d.tabela = c.relname
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p') and c.relrowsecurity
       and exists (select 1 from pg_attribute a
                    where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped)
     order by c.relname
  loop
    if not (has_any_column_privilege('authenticated', r.oid, 'insert')
            or has_any_column_privilege('authenticated', r.oid, 'update')
            or has_table_privilege('authenticated', r.oid, 'delete')) then
      continue;                                   -- server-only table: no policies, as before
    end if;
    if r.inserir is not null then
      perform public.fn_definir_papel_minimo(r.relname, r.inserir, r.alterar, r.apagar);
    elsif (select count(*) from pg_policy p where p.polrelid = r.oid and not p.polpermissive
             and p.polname in ('papel_minimo_insert','papel_minimo_update','papel_minimo_delete')) < 3 then
      perform public.fn_definir_papel_minimo(r.relname, 'agent', 'agent', 'agent', true);
    end if;
  end loop;
end $$;

-- 4. Privileges: anon holds no table, view or sequence; extension tables are server-only.
create or replace function public.fn_fechar_privilegios_de_tabela() returns void
language plpgsql set search_path = public as $$
declare r record;
begin
  for r in select c.relname, c.relkind from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','S')
              and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e') loop
    if r.relkind = 'S' then
      if has_sequence_privilege('anon', format('public.%I', r.relname), 'usage, select, update') then
        execute format('revoke all on sequence public.%I from anon', r.relname);
      end if;
    elsif has_table_privilege('anon', format('public.%I', r.relname), 'select, insert, update, delete, truncate, references, trigger') then
      execute format('revoke all on public.%I from anon', r.relname);
    end if;
  end loop;
  -- `m_*` is the name `fn_modulo_dados_compilar` gives extension tables; the core does not use this prefix.
  for r in select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'
             and relname like 'm\_%' and has_table_privilege('authenticated', oid, 'select, insert, update, delete') loop
    execute format('revoke all on public.%I from authenticated', r.relname);
  end loop;
end $$;
revoke execute on function public.fn_definir_papel_minimo(text, text, text, text, boolean), public.fn_papeis_minimos_declarados(),
  public.fn_aplicar_papel_minimo(), public.fn_fechar_privilegios_de_tabela() from public, anon, authenticated, service_role;

-- 5. Modules and extensions go through the same door: whoever creates an organization table ends here.
create or replace function public.fn_proteger_modulo_provisionado() returns void
language plpgsql set search_path = public as $$
begin
  perform public.fn_proteger_tabelas_de_organizacao();
  perform public.fn_aplicar_travas_de_suporte();
  perform public.fn_fechar_privilegios_de_tabela();   -- before the floor: `m_*` tables become server-only
  perform public.fn_aplicar_papel_minimo();
end $$;

-- The baseline body never grants these by default; a base updated by migrations only still did (the grants already
-- given are revoked by `fn_fechar_privilegios_de_tabela` below). `supabase_admin` is the owner that applies the
-- schema when SUPABASE_DB_ADMIN_URL is set; only a role that holds it can change its defaults, and only such a role
-- can create objects as it. Idempotent.
do $$
declare v_dono name;
begin
  for v_dono in select r.rolname from pg_roles r
                 where r.rolname in ('postgres', 'supabase_admin', current_user) and pg_has_role(current_user, r.oid, 'usage') loop
    execute format('alter default privileges for role %I in schema public revoke all on tables from anon', v_dono);
    execute format('alter default privileges for role %I in schema public revoke all on sequences from anon', v_dono);
  end loop;
end $$;

-- 6. The calls (last statements of the migration and last block of the baseline appendix).
select public.fn_fechar_privilegios_de_tabela();
select public.fn_aplicar_papel_minimo();
