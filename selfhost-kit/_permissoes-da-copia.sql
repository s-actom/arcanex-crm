-- Run by backup.sh: writes the permissions of `public` as they are in the source,
-- read from the catalog (names quoted by %I/regprocedure), never from dump text.
-- Every object is first taken back from the API roles, then granted what the
-- source grants, so the destination's default privileges do not matter. The
-- schema itself comes last, after `-- arcanex-porta: abaixo`: restore.sh holds
-- those lines until the access rules have been checked.
-- Empty search_path, as the dump sets it: every name below comes out qualified.
set search_path = '';
with alvo(ordem, tipo, nome, dono, acl, padrao, coluna) as (
  select 1, case c.relkind when 'S' then 'SEQUENCE' else 'TABLE' end, format('%I.%I', 'public', c.relname),
         c.relowner, c.relacl, acldefault(case c.relkind when 'S' then 's'::"char" else 'r'::"char" end, c.relowner), null::text
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f','S')
     and (c.relacl is not null or not exists (select 1 from pg_depend d
           where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e'))
  union all
  select 2, 'TABLE', format('%I.%I', 'public', c.relname), c.relowner, a.attacl, '{}'::aclitem[], format('%I', a.attname)
    from pg_attribute a join pg_class c on c.oid = a.attrelid
   where c.relnamespace = 'public'::regnamespace and a.attacl is not null and not a.attisdropped
  union all
  select 3, case p.prokind when 'p' then 'PROCEDURE' else 'FUNCTION' end,
         p.oid::regprocedure::text,
         p.proowner, p.proacl, acldefault('f', p.proowner), null
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and (p.proacl is not null or not exists (select 1 from pg_depend d
           where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'))
  union all
  select 4, case t.typtype when 'd' then 'DOMAIN' else 'TYPE' end, format('%I.%I', 'public', t.typname),
         t.typowner, t.typacl, acldefault('T', t.typowner), null
    from pg_type t where t.typnamespace = 'public'::regnamespace and t.typacl is not null
), quem as (
  select a.*, case when x.grantee = 0 then 'PUBLIC' else format('%I', pg_get_userbyid(x.grantee)) end as papel,
         x.grantee, x.privilege_type as priv, x.is_grantable as repassa
    from alvo a, aclexplode(coalesce(a.acl, a.padrao)) x
   where x.grantee <> a.dono and x.privilege_type <> 'MAINTAIN'
), linhas(parte, ordem, nome, linha) as (
  select 1, ordem, nome, format('REVOKE ALL ON %s %s FROM PUBLIC, anon, authenticated, service_role;',
         case tipo when 'DOMAIN' then 'TYPE' else tipo end, nome)
    from alvo where coluna is null
  union all
  select 2, ordem, nome, format('GRANT %s ON %s %s TO %s%s;',
         string_agg(priv || coalesce(' (' || coluna || ')', ''), ',' order by priv),
         case tipo when 'DOMAIN' then 'TYPE' else tipo end, nome, papel,
         case when repassa then ' WITH GRANT OPTION' else '' end)
    from quem group by ordem, tipo, nome, coluna, papel, repassa
  union all
  select 3, 0, '', format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT %s ON %s TO %s%s;',
         pg_get_userbyid(d.defaclrole), string_agg(x.privilege_type, ',' order by x.privilege_type),
         case d.defaclobjtype when 'r' then 'TABLES' when 'S' then 'SEQUENCES' when 'f' then 'FUNCTIONS' else 'TYPES' end,
         case when x.grantee = 0 then 'PUBLIC' else format('%I', pg_get_userbyid(x.grantee)) end,
         case when x.is_grantable then ' WITH GRANT OPTION' else '' end)
    from pg_default_acl d, aclexplode(d.defaclacl) x
   where d.defaclnamespace = 'public'::regnamespace and x.privilege_type <> 'MAINTAIN'
   group by d.defaclrole, d.defaclobjtype, x.grantee, x.is_grantable
  union all
  select 4, 0, '', '-- arcanex-porta: abaixo'
  union all
  select 5, 0, '', format('GRANT %s ON SCHEMA public TO %s%s;',
         string_agg(x.privilege_type, ',' order by x.privilege_type),
         case when x.grantee = 0 then 'PUBLIC' else format('%I', pg_get_userbyid(x.grantee)) end,
         case when x.is_grantable then ' WITH GRANT OPTION' else '' end)
    from pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) x
   where n.nspname = 'public' and x.grantee <> n.nspowner
   group by x.grantee, x.is_grantable
)
select linha from linhas order by parte, ordem, nome, linha;
