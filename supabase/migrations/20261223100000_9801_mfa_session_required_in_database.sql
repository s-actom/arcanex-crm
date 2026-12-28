-- 9801 - the second factor holds in the database, not only on the screens
-- manifest: A session that has not proven its second factor (aal1 with a verified TOTP factor and no trusted device) no longer reads or writes anything: a restrictive policy `mfa_session_proven` on every table the session reaches and on `storage.objects`, and the helpers behind RLS and the `security definer` functions ask `fn_session_mfa_proven()` (platform power stays strict, `aal2` only). Push recipients are still evaluated by what they may see. Proof: `tests/invariants/mfa-session-required-in-database.test.ts`.
--
-- Also: removing a factor ends the other sessions and the access already issued to them
-- (`mfa_session_cutoffs`), optional modules are born locked, and an index
-- for the recovery code lookup.
-- Restrictive policies can only narrow. Idempotent: a second run issues no DDL
-- on the tables. `create or replace` keeps the existing grants of the functions
-- redefined here.

-- A token stays signed until it expires. Removing a factor ends the sessions, and for
-- those accounts, and only those, the database checks that the token's session still exists.
-- Claims without a session id (the push evaluation writes them) are not looked up.
create table if not exists public.mfa_session_cutoffs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  ended_at timestamptz not null default now()
);
alter table public.mfa_session_cutoffs enable row level security;
revoke all on public.mfa_session_cutoffs from anon, authenticated;
grant select, insert, update, delete on public.mfa_session_cutoffs to service_role;

create or replace function public.fn_session_revoked()
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  -- Read once: `auth.uid()` in the query would parse the claims again for every mark.
  v_user uuid := auth.uid();
  v_session text;
begin
  if not exists (select 1 from public.mfa_session_cutoffs where user_id = v_user) then
    return false;
  end if;
  v_session := nullif(auth.jwt()->>'session_id', '');
  return v_session is not null and not exists (
    select 1 from auth.sessions where id = v_session::uuid and user_id = v_user);
end $$;
revoke execute on function public.fn_session_revoked() from public, anon, authenticated;

-- Same answer as before (0747), in plpgsql: row-level callers reach it once per
-- row, and a `security definer` SQL function plans itself again on every call.
create or replace function public.fn_session_mfa_proven()
returns boolean language plpgsql stable security definer set search_path=public as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null or public.fn_session_revoked() then return false; end if;
  return coalesce(auth.jwt()->>'aal','aal1')='aal2' or not exists(
    select 1 from auth.mfa_factors where user_id=v_user and factor_type='totp' and status='verified')
  or exists(select 1 from public.mfa_trusted_devices d
   join auth.mfa_factors f on f.id=d.factor_id and f.user_id=d.user_id and f.status='verified'
   where d.user_id=v_user and d.session_id::text=auth.jwt()->>'session_id' and d.expires_at>now());
end $$;

create or replace function public.fn_user_org_ids()
returns setof uuid language sql stable security definer set search_path = public as $$
 select organization_id from public.user_organizations
  where user_id=auth.uid() and revoked_at is null and (select public.fn_session_mfa_proven())
 union select (s->>'organization_id')::uuid from (select public.fn_support_context() s) c where s->>'status'='active';
$$;

create or replace function public.fn_user_role_in_org(p_org uuid)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_support jsonb := public.fn_support_context();
begin
  if v_support->>'status' = 'active' and (v_support->>'organization_id')::uuid = p_org then
    return case when v_support->>'access_mode' = 'full' then 'admin' else 'viewer' end;
  end if;
  if not public.fn_session_mfa_proven() then return null; end if;
  return (select role from public.user_organizations
           where user_id = v_user and organization_id = p_org and revoked_at is null limit 1);
end $$;

-- Strict on purpose: a trusted device never opens platform power.
create or replace function public.fn_is_platform_admin()
returns boolean language plpgsql stable security definer set search_path = public as $$
declare v_user uuid := auth.uid();
begin
  if not exists (select 1 from public.platform_admins pa where pa.user_id = v_user and pa.revoked_at is null) then
    return false;
  end if;
  return not public.fn_session_revoked()
     and (coalesce(auth.jwt()->>'aal','aal1') = 'aal2' or not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = v_user and f.factor_type = 'totp' and f.status = 'verified'));
end $$;

create or replace function public.fn_is_platform_admin_full()
returns boolean language sql stable security definer set search_path=public as $$
  select exists (
    select 1 from public.platform_admins pa
    where pa.user_id = auth.uid() and pa.revoked_at is null and pa.scope = 'full' and not public.fn_session_revoked()
      and (coalesce(auth.jwt()->>'aal','aal1') = 'aal2' or not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = pa.user_id and f.factor_type = 'totp' and f.status = 'verified'))
  );
$$;

create or replace function public.fn_agencia_autoridade(p_actor uuid,p_agencia uuid)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select not public.fn_session_revoked() and public.fn_agencias_ligado() and exists(select 1 from agencia_configuracoes c
 join organizations o on o.id=c.organization_id
 join user_organizations u on u.organization_id=o.id
 where c.organization_id=p_agencia and c.habilitada and o.status='active'
 and u.user_id=p_actor and u.role='admin' and u.accepted_at is not null and u.revoked_at is null);
$$;

create or replace function public.fn_agencia_pode_gerir(p_agencia uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select not public.fn_session_revoked() and public.fn_agencias_ligado() and exists (
    select 1 from public.agencia_configuracoes c
    join public.organizations o on o.id = c.organization_id
    join public.user_organizations u on u.organization_id = c.organization_id
    where c.organization_id = p_agencia and c.habilitada and o.status = 'active'
      and u.user_id = auth.uid() and u.role = 'admin'
      and u.revoked_at is null and u.accepted_at is not null
      and public.fn_support_context() is null
  );
$$;

create or replace function public.fn_member_role_in_org(p_user uuid, p_org uuid)
returns text language sql stable security definer set search_path = public as $$
  select uo.role from public.user_organizations uo
   where uo.user_id = p_user and uo.organization_id = p_org and uo.revoked_at is null
     and (auth.uid() is null or (public.fn_session_mfa_proven() and exists (
         select 1 from public.user_organizations me
          where me.user_id = auth.uid() and me.organization_id = p_org and me.revoked_at is null)))
   limit 1;
$$;

-- The computed fields below are called once per row. A positive answer is kept for the
-- rest of the statement, keyed by the claims that produced it, so the question is asked
-- once per query. Setting it by hand needs the same SQL access that can set the claims.
create or replace function public.fn_session_mfa_remember()
returns boolean language plpgsql set search_path = public as $$
begin
  if not public.fn_session_mfa_proven() then
    return false;
  end if;
  perform set_config('arcanex.mfa_proven', statement_timestamp()::text
    || coalesce(current_setting('request.jwt.claim.sub', true), '')
    || coalesce(current_setting('request.jwt.claims', true), ''), true);
  return true;
end $$;
revoke execute on function public.fn_session_mfa_remember() from public, anon, authenticated, service_role;

create or replace function public.contato_pessoal(c public.conversations)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select case
    when exists (select 1 from public.conversations x
                  where x.id = c.id and x.organization_id = c.organization_id
                    and x.contact_id is not distinct from c.contact_id)
     and (current_setting('role') in ('none', 'service_role')
      or exists (select 1 from public.user_organizations u
                  where u.user_id = auth.uid() and u.organization_id = c.organization_id
                    and u.revoked_at is null
                    and (current_setting('arcanex.mfa_proven', true) = statement_timestamp()::text
                          || coalesce(current_setting('request.jwt.claim.sub', true), '')
                          || coalesce(current_setting('request.jwt.claims', true), '')
                         or public.fn_session_mfa_remember()))
      or public.fn_is_platform_admin())
    then coalesce((select k.is_personal from public.contacts k
                    where k.id = c.contact_id and k.organization_id = c.organization_id), false)
    else true
  end
$$;

-- Only a personal contact has an owner to tell, so nobody else is asked anything.
create or replace function public.contato_dono_pessoal(c public.conversations)
  returns uuid
  language sql
  security definer
  stable
  set search_path = public
as $$
  select case
    when exists (select 1 from public.conversations x
                  where x.id = c.id and x.organization_id = c.organization_id
                    and x.contact_id is not distinct from c.contact_id)
     and (current_setting('role') in ('none', 'service_role')
      or exists (select 1 from public.user_organizations u
                  where u.user_id = auth.uid() and u.organization_id = c.organization_id
                    and u.revoked_at is null
                    and (current_setting('arcanex.mfa_proven', true) = statement_timestamp()::text
                          || coalesce(current_setting('request.jwt.claim.sub', true), '')
                          || coalesce(current_setting('request.jwt.claims', true), '')
                         or public.fn_session_mfa_remember()))
      or public.fn_is_platform_admin())
    then k.personal_owner_user_id
  end
  from public.contacts k
   where k.id = c.contact_id and k.organization_id = c.organization_id and k.is_personal
$$;

create or replace function public.contato_pessoal(l public.crm_leads)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select case
    when exists (select 1 from public.crm_leads x
                  where x.id = l.id and x.organization_id = l.organization_id
                    and x.contact_id is not distinct from l.contact_id)
     and (current_setting('role') in ('none', 'service_role')
      or exists (select 1 from public.user_organizations u
                  where u.user_id = auth.uid() and u.organization_id = l.organization_id
                    and u.revoked_at is null
                    and (current_setting('arcanex.mfa_proven', true) = statement_timestamp()::text
                          || coalesce(current_setting('request.jwt.claim.sub', true), '')
                          || coalesce(current_setting('request.jwt.claims', true), '')
                         or public.fn_session_mfa_remember()))
      or public.fn_is_platform_admin())
    then coalesce((select k.is_personal from public.contacts k
                    where k.id = l.contact_id and k.organization_id = l.organization_id), false)
    else true
  end
$$;

create or replace function public.contato_pessoal(v public.voice_calls)
  returns boolean
  language sql
  security definer
  stable
  set search_path = public
as $$
  select case
    when exists (select 1 from public.voice_calls x
                  where x.id = v.id and x.organization_id = v.organization_id
                    and x.contact_id is not distinct from v.contact_id)
     and (current_setting('role') in ('none', 'service_role')
      or exists (select 1 from public.user_organizations u
                  where u.user_id = auth.uid() and u.organization_id = v.organization_id
                    and u.revoked_at is null
                    and (current_setting('arcanex.mfa_proven', true) = statement_timestamp()::text
                          || coalesce(current_setting('request.jwt.claim.sub', true), '')
                          || coalesce(current_setting('request.jwt.claims', true), '')
                         or public.fn_session_mfa_remember()))
      or public.fn_is_platform_admin())
    then coalesce((select k.is_personal from public.contacts k
                    where k.id = v.contact_id and k.organization_id = v.organization_id), false)
    else true
  end
$$;

create or replace function public.fn_push_inscricoes_que_veem_a_conversa(
  p_org uuid,
  p_conversation uuid
) returns table (id uuid, user_id uuid, endpoint text, p256dh text, auth text)
language plpgsql volatile security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_assigned uuid;
  v_user uuid;
  v_claims text := current_setting('request.jwt.claims', true);
  v_claim text := current_setting('request.jwt.claim', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
begin
  select c.assigned_to_user_id into v_assigned
    from public.conversations c
   where c.id = p_conversation and c.organization_id = p_org;
  if not found then
    return;
  end if;

  -- auth.uid()/auth.jwt() leem estas três; só `claims` carrega o inscrito.
  perform set_config('request.jwt.claim', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  for v_user in
    select distinct s.user_id from public.push_subscriptions s where s.organization_id = p_org
     order by s.user_id
  loop
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'aal', 'aal2')::text, true);
    if public.fn_can_view_conversation(p_org, v_assigned) then
      return query
        select s.id, s.user_id, s.endpoint, s.p256dh, s.auth
          from public.push_subscriptions s
         where s.organization_id = p_org and s.user_id = v_user;
    end if;
  end loop;

  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim', coalesce(v_claim, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
end;
$$;

create or replace function public.fn_push_inscricoes_que_veem_o_negocio(
  p_org uuid,
  p_lead uuid
) returns table (id uuid, user_id uuid, endpoint text, p256dh text, auth text, ampla boolean)
language plpgsql volatile security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_dono uuid;
  v_user uuid;
  v_claims text := current_setting('request.jwt.claims', true);
  v_claim text := current_setting('request.jwt.claim', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
begin
  select l.owner_user_id into v_dono
    from public.crm_leads l
   where l.id = p_lead and l.organization_id = p_org;
  if not found then
    return;
  end if;

  -- auth.uid()/auth.jwt() leem estas três; só `claims` carrega o inscrito.
  perform set_config('request.jwt.claim', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  for v_user in
    select distinct s.user_id from public.push_subscriptions s
     where s.organization_id = p_org
     order by s.user_id
  loop
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'aal', 'aal2')::text, true);
    if public.fn_can_view_lead(p_org, v_dono) then
      return query
        select s.id, s.user_id, s.endpoint, s.p256dh, s.auth,
               public.fn_role_at_least(p_org, 'manager')
          from public.push_subscriptions s
         where s.organization_id = p_org and s.user_id = v_user;
    end if;
  end loop;

  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim', coalesce(v_claim, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
end;
$$;

-- Plants the restrictive lock on every table a session can reach. A migration
-- that creates such a table calls this again; the completeness case in
-- tests/invariants/mfa-session-required-in-database.test.ts catches a missed one.
create or replace function public.fn_apply_mfa_session_locks()
returns void language plpgsql set search_path = public as $$
declare r record; q constant text := '( SELECT fn_session_mfa_proven() AS fn_session_mfa_proven)';
begin
  for r in select c.oid, n.nspname, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r','p') and c.relrowsecurity
      and (n.nspname = 'public' or (n.nspname = 'storage' and c.relname = 'objects'))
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
revoke execute on function public.fn_apply_mfa_session_locks() from public, anon, authenticated, service_role;

-- The tables of an optional module are created later, by its provisioning.
create or replace function public.fn_proteger_modulo_provisionado()
returns void language plpgsql set search_path = public as $f$
begin
  perform public.fn_proteger_tabelas_de_organizacao();
  perform public.fn_aplicar_travas_de_suporte();
  perform public.fn_apply_mfa_session_locks();
end $f$;
revoke execute on function public.fn_proteger_modulo_provisionado() from public, anon, authenticated, service_role;

-- Removing a factor (recovery code, operator reset) ends the sessions that were
-- only as strong as the password, and the access already issued to them.
-- Who applied an earlier form of 9801 would keep both, and a one-argument call would be ambiguous.
drop function if exists public.fn_end_user_sessions(uuid);
create or replace function public.fn_end_user_sessions(p_user uuid, p_keep uuid default null)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  -- Marks older than any token they could refuse (30 days, far above the access token lifetime).
  delete from public.mfa_session_cutoffs where ended_at < now() - interval '30 days';
  insert into public.mfa_session_cutoffs (user_id) values (p_user)
    on conflict (user_id) do update set ended_at = now();
  delete from auth.sessions where user_id = p_user and id is distinct from p_keep;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.fn_end_user_sessions(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_end_user_sessions(uuid, uuid) to service_role;

-- The owner turning verification off keeps the session that did it and ends the others.
-- Only a session that proved the code may, so a stolen password ends nothing.
create or replace function public.fn_end_other_sessions()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_session uuid := nullif(auth.jwt()->>'session_id', '')::uuid;
  n integer;
begin
  if auth.uid() is null or v_session is null or coalesce(auth.jwt()->>'aal', 'aal1') <> 'aal2'
     or public.fn_session_revoked() then
    raise exception 'mfa_required' using errcode = '42501';
  end if;
  -- Marks older than any token they could refuse (30 days, far above the access token lifetime).
  delete from public.mfa_session_cutoffs where ended_at < now() - interval '30 days';
  insert into public.mfa_session_cutoffs (user_id) values (auth.uid())
    on conflict (user_id) do update set ended_at = now();
  delete from auth.sessions where user_id = auth.uid() and id <> v_session;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.fn_end_other_sessions() from public, anon;
grant execute on function public.fn_end_other_sessions() to authenticated;

-- Asked once per statement, not once per message.
alter policy messages_select on public.messages using (
  (select public.fn_is_platform_admin())
  or exists (select 1 from public.conversations c where c.id = messages.conversation_id));

create index if not exists idx_recovery_code_hash on public.user_recovery_codes (code_hash) where used_at is null;

do $$ begin perform public.fn_apply_mfa_session_locks(); end $$;

notify pgrst, 'reload schema';
