-- manifest: **A table that is not the product's no longer stops the update.** An operator may keep tables of their own in `public`, created by another role. The routines that walk every table tried to change them too, and the update stopped with `must be owner of table`. They now touch only what the role that applies the schema can change; the kit names the ones left as they are, and still stops, with the database untouched, when a table of the product belongs to somebody else.
-- 9840 - tables of another owner are left alone

create or replace function public.fn_proteger_tabelas_de_organizacao()
returns void
language plpgsql
set search_path = public
as $f$
declare r record;
begin
 for r in
   select c.relname
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and not c.relrowsecurity
      and pg_has_role(c.relowner, 'usage')   -- a table of the operator's own role is not ours to change
      and exists (
        select 1 from pg_attribute a
         where a.attrelid = c.oid
           and a.attname = 'organization_id'
           and a.attnum > 0
           and not a.attisdropped)
    order by c.relname
 loop
   execute format('alter table public.%I enable row level security', r.relname);
   execute format('revoke all on public.%I from anon', r.relname);
   execute format('drop policy if exists tenant_isolation_%s_all on public.%I', r.relname, r.relname);
   execute format(
     'create policy tenant_isolation_%s_all on public.%I for all
        using (organization_id in (select * from public.fn_user_org_ids()))
        with check (organization_id in (select * from public.fn_user_org_ids()))',
     r.relname, r.relname);
 end loop;
end $f$;

create or replace function public.fn_aplicar_travas_de_suporte()
returns void
language plpgsql
set search_path = public
as $f$
declare r record; p record; v_check text;
begin
 for r in select c.oid,c.relname,case when c.relname='organizations' then 'id' else 'organization_id' end as col,
  has_table_privilege('authenticated',c.oid,'insert') or has_table_privilege('authenticated',c.oid,'update') or has_table_privilege('authenticated',c.oid,'delete') as gravavel
 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind='r' and c.relrowsecurity and pg_has_role(c.relowner,'usage')
 and (exists(select 1 from pg_attribute a where a.attrelid=c.oid and a.attname='organization_id' and not a.attisdropped) or c.relname='organizations')
 loop
 v_check:=format('public.fn_support_write_allowed(%I)',r.col);
 for p in select x.nome,x.cmd,x.cmd_sql,x.usa_using,x.usa_check,k.oid as existente,
   not k.polpermissive and k.polcmd=x.cmd and k.polroles=array['authenticated'::regrole::oid]
    and pg_get_expr(k.polqual,k.polrelid) is not distinct from case when x.usa_using then substr(v_check,8) end
    and pg_get_expr(k.polwithcheck,k.polrelid) is not distinct from case when x.usa_check then substr(v_check,8) end as igual
  from (values ('support_write_insert','a'::"char",'insert',false,true),('support_write_update','w','update',true,true),('support_write_delete','d','delete',true,false)) x(nome,cmd,cmd_sql,usa_using,usa_check)
  left join pg_policy k on k.polrelid=r.oid and k.polname=x.nome
 loop
  -- Tabela server-only mantém ZERO policies, contrato mais restritivo. A trava que já está
  -- certa fica: recriá-la prende uma entrada da tabela de trancas até ao fim da transação.
  if p.existente is not null and (not r.gravavel or not p.igual) then
   execute format('drop policy %I on public.%I',p.nome,r.relname);
  end if;
  if r.gravavel and p.igual is not true then
   execute format('create policy %I on public.%I as restrictive for %s to authenticated',p.nome,r.relname,p.cmd_sql)
    ||case when p.usa_using then ' using ('||v_check||')' else '' end
    ||case when p.usa_check then ' with check ('||v_check||')' else '' end;
  end if;
 end loop;
 end loop;
end $f$;

create or replace function public.fn_apply_mfa_session_locks()
returns void language plpgsql set search_path = public as $$
declare r record; q constant text := '( SELECT fn_session_mfa_proven() AS fn_session_mfa_proven)';
begin
  for r in select c.oid, n.nspname, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r','p') and c.relrowsecurity
      and ((n.nspname = 'public' and pg_has_role(c.relowner, 'usage')) or (n.nspname = 'storage' and c.relname = 'objects'))
  loop
    if r.nspname = 'public' and not has_any_column_privilege('authenticated', r.oid, 'select,insert,update')
       and not has_table_privilege('authenticated', r.oid, 'delete') then
      -- Guarded: even a no-op `drop policy if exists` locks the table.
      if exists (select 1 from pg_policy p where p.polrelid = r.oid and p.polname = 'mfa_session_proven') then
        execute format('drop policy mfa_session_proven on %I.%I', r.nspname, r.relname);
      end if;
      continue;  -- server-only tables keep zero policies
    end if;
    if exists (select 1 from pg_policy p where p.polrelid = r.oid and p.polname = 'mfa_session_proven'
         and not p.polpermissive and p.polcmd = '*' and p.polroles = array['authenticated'::regrole::oid]
         and pg_get_expr(p.polqual, p.polrelid) = q and pg_get_expr(p.polwithcheck, p.polrelid) = q) then
      continue;  -- already in place: no lock taken on re-apply
    end if;
    execute format('drop policy if exists mfa_session_proven on %I.%I', r.nspname, r.relname);
    execute format('create policy mfa_session_proven on %I.%I as restrictive for all to authenticated '
      'using ((select public.fn_session_mfa_proven())) with check ((select public.fn_session_mfa_proven()))', r.nspname, r.relname);
  end loop;
end $$;

create or replace function public.fn_aplicar_papel_minimo() returns void
language plpgsql set search_path = public as $$
declare r record;
begin
  for r in
    select c.oid, c.relname, d.inserir, d.alterar, d.apagar
      from pg_class c
      left join public.fn_papeis_minimos_declarados() d on d.tabela = c.relname
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p') and c.relrowsecurity
       and pg_has_role(c.relowner, 'usage')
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

create or replace function public.fn_fechar_privilegios_de_tabela() returns void
language plpgsql set search_path = public as $$
declare r record;
begin
  for r in select c.relname, c.relkind from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','S') and pg_has_role(c.relowner, 'usage')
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
  for r in select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and pg_has_role(relowner, 'usage')
             and relname like 'm\_%' and has_table_privilege('authenticated', oid, 'select, insert, update, delete') loop
    execute format('revoke all on public.%I from authenticated', r.relname);
  end loop;
end $$;

create or replace function public.fn_lgpd_indexar_chaves()
returns void language plpgsql set search_path = public, pg_temp as $$
declare r record;
begin
  for r in
    select c.relname as tabela, a.attname as coluna, a.attnotnull as obrigatoria
      from pg_constraint k
      join pg_class c on c.oid = k.conrelid and c.relnamespace = 'public'::regnamespace
      join lateral unnest(k.conkey, k.confkey) u(col, fcol) on true
      join pg_attribute fa on fa.attrelid = k.confrelid and fa.attnum = u.fcol and fa.attname = 'id'
      join pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.col
     where k.contype = 'f' and pg_has_role(c.relowner, 'usage')
       and k.confrelid = any (array['public.contacts', 'public.conversations', 'public.messages', 'public.crm_leads',
             'public.crm_lead_activities', 'public.demandas', 'public.agent_cases', 'public.job_queue',
             'public.people', 'public.companies',
             -- the other roots of «clear data»
             'public.calendar_appointments', 'public.crm_tasks', 'public.orders', 'public.crm_proposals', 'public.vendas_registradas',
             'public.pagamento_recebimentos', 'public.webhook_lead_captures', 'public.voice_calls', 'public.import_batches',
             -- what a company being deleted drags along by the thousand
             'public.event_log', 'public.channel_sessions', 'public.ai_agents', 'public.crm_stages', 'public.crm_pipelines'
             ]::regclass[])
       and not exists (select 1 from pg_index i
                        where i.indrelid = k.conrelid and i.indisvalid and i.indkey[0] = a.attnum
                          and (i.indpred is null or pg_get_expr(i.indpred, i.indrelid) = format('(%s IS NOT NULL)', a.attname)))
     group by 1, 2, 3 order by 1, 2
  loop
    execute format('create index if not exists %I on public.%I (%I)%s', left(r.tabela || '_' || r.coluna, 56) || '_fk_idx',
      r.tabela, r.coluna, case when r.obrigatoria then '' else format(' where %I is not null', r.coluna) end);
  end loop;
end;
$$;

revoke execute on function public.fn_proteger_tabelas_de_organizacao(), public.fn_aplicar_travas_de_suporte(), public.fn_apply_mfa_session_locks(),
  public.fn_aplicar_papel_minimo(), public.fn_fechar_privilegios_de_tabela(), public.fn_lgpd_indexar_chaves() from public, anon, authenticated, service_role;
