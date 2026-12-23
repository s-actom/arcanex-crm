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
            else has_any_column_privilege('anon', c.oid, 'select, insert, update') or has_table_privilege('anon', c.oid, 'delete, truncate') end
union all
-- d) extension table open to the session
select 'extensao aberta a sessao: ' || c.relname from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'm\_%'
   and has_table_privilege('authenticated', c.oid, 'select, insert, update, delete')
union all
-- f) a declared table whose floor is not the one declared
select 'piso diferente do declarado: ' || d.tabela || '.' || v.cmd
  from public.fn_papeis_minimos_declarados() d
 cross join lateral (values ('insert', d.inserir), ('update', d.alterar), ('delete', d.apagar)) v(cmd, papel)
  join pg_policy p on p.polrelid = to_regclass(format('public.%I', d.tabela))
   and p.polname = 'papel_minimo_' || v.cmd and not p.polpermissive
 cross join lateral (values (pg_get_expr(p.polqual, p.polrelid)), (pg_get_expr(p.polwithcheck, p.polrelid))) e(expr)
 where e.expr is not null and e.expr is distinct from case v.papel
         when 'ninguem' then 'false'
         when 'plataforma' then '( SELECT fn_is_platform_admin_full() AS fn_is_platform_admin_full)'
         else format('((organization_id IN ( SELECT fn_orgs_com_papel(%L::text) AS fn_orgs_com_papel)) OR ( SELECT fn_is_platform_admin_full() AS fn_is_platform_admin_full))', v.papel) end
union all
-- g) any floor, declared or per-row, that is not one of the shapes that asks for a role
select 'piso de forma desconhecida: ' || p.polrelid::regclass || '.' || p.polname from pg_policy p
 cross join lateral (values (pg_get_expr(p.polqual, p.polrelid)), (pg_get_expr(p.polwithcheck, p.polrelid))) e(expr)
 where p.polname like 'papel\_minimo\_%'
   and e.expr !~ ('^(false'
     || '|\( SELECT fn_is_platform_admin_full\(\) AS fn_is_platform_admin_full\)'
     || '|\(\(organization_id IN \( SELECT fn_orgs_com_papel\(''(viewer|agent|manager|admin)''::text\) AS fn_orgs_com_papel\)\) OR \( SELECT fn_is_platform_admin_full\(\) AS fn_is_platform_admin_full\)\)'
     || '|\(fn_role_at_least\(organization_id, ''(agent|manager|admin)''::text\) OR \( SELECT fn_is_platform_admin_full\(\) AS fn_is_platform_admin_full\)\)'
     || '|\(\(fn_role_at_least\(organization_id, ''(agent|manager|admin)''::text\) OR \( SELECT fn_is_platform_admin_full\(\) AS fn_is_platform_admin_full\)\) AND .*\)'
     -- The same floor asked once per statement, with the row conditions of `messages` after it (9834).
     || '|\(\(\(organization_id IN \( SELECT fn_orgs_com_papel\(''(agent|manager|admin)''::text\) AS fn_orgs_com_papel\)\) OR \( SELECT fn_is_platform_admin_full\(\) AS fn_is_platform_admin_full\)\) AND .*\))$')
union all
-- h) a floor addressed to a role the session never has
select 'piso dirigido a outro papel: ' || p.polrelid::regclass || '.' || p.polname from pg_policy p
 where p.polname like 'papel\_minimo\_%'
   and not (p.polroles = '{0}'::oid[] or p.polroles @> array[(select oid from pg_roles where rolname = 'authenticated')])
union all
-- e) list entry for a table that no longer exists
select 'linha morta na lista: ' || d.tabela from public.fn_papeis_minimos_declarados() d
 where to_regclass(format('public.%I', d.tabela)) is null
order by 1;
