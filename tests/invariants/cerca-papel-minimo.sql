-- THE FENCE. One row per defect; no rows = green. Run with every module provisioned.
-- Used by tests/invariants/papel-minimo-por-tabela.test.ts.
-- a) organization table the session can write without the three declared policies
select 'sem papel minimo declarado: ' || c.relname as defeito
  from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p')
   and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped)
   and (has_any_column_privilege('authenticated', c.oid, 'insert') or has_any_column_privilege('authenticated', c.oid, 'update')
        or has_table_privilege('authenticated', c.oid, 'delete'))
   and (not c.relrowsecurity
        or (select count(*) from pg_policy p where p.polrelid = c.oid and not p.polpermissive
              and (p.polname, p.polcmd) in (('papel_minimo_insert','a'),('papel_minimo_update','w'),('papel_minimo_delete','d'))) < 3)
union all
-- b) a floor that lets the viewer write outside the single exception
select 'piso abre ao viewer: ' || p.polrelid::regclass from pg_policy p
 where p.polname like 'papel_minimo_%' and pg_get_expr(coalesce(p.polwithcheck, p.polqual), p.polrelid) ~ '''viewer'''
   and p.polrelid <> to_regclass('public.push_subscriptions')
union all
-- c) anon holding any privilege on a table, view or sequence
select 'anon com privilegio: ' || c.relname from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','S')
   and case when c.relkind = 'S' then has_sequence_privilege('anon', c.oid, 'usage, select, update')
            else has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate') end
union all
-- d) extension table open to the session
select 'extensao aberta a sessao: ' || c.relname from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'm\_%'
   and has_table_privilege('authenticated', c.oid, 'select, insert, update, delete')
union all
-- e) list entry for a table that no longer exists
select 'linha morta na lista: ' || d.tabela from public.fn_papeis_minimos_declarados() d
 where to_regclass(format('public.%I', d.tabela)) is null
order by 1;
