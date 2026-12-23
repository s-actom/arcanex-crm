-- 9801 - the second factor holds in the database, not only on the screens
-- manifest: A session that has not proven its second factor (aal1 with a verified TOTP factor and no trusted device) no longer reads or writes anything: a restrictive policy `mfa_session_proven` on every table the session reaches and on `storage.objects`, and the helpers behind RLS and the `security definer` functions ask `fn_session_mfa_proven()` (platform power stays strict, `aal2` only). Push recipients are still evaluated by what they may see. Proof: `tests/invariants/mfa-session-required-in-database.test.ts`.
--
-- Also: `fn_end_user_sessions` for the server, optional modules born locked, and an index
-- for the recovery code lookup.
-- Restrictive policies can only narrow. Idempotent: a second run issues no DDL
-- on the tables. `create or replace` keeps the existing grants of the functions
-- redefined here.

-- Same answer as before (0747), in plpgsql: row-level callers reach it once per
-- row, and a `security definer` SQL function plans itself again on every call.
create or replace function public.fn_session_mfa_proven()
returns boolean language plpgsql stable security definer set search_path=public as $$
begin
  return auth.uid() is not null and (coalesce(auth.jwt()->>'aal','aal1')='aal2' or not exists(
  select 1 from auth.mfa_factors where user_id=auth.uid() and factor_type='totp' and status='verified')
  or exists(select 1 from public.mfa_trusted_devices d
   join auth.mfa_factors f on f.id=d.factor_id and f.user_id=d.user_id and f.status='verified'
   where d.user_id=auth.uid() and d.session_id::text=auth.jwt()->>'session_id' and d.expires_at>now()));
end $$;

create or replace function public.fn_user_org_ids()
returns setof uuid language sql stable security definer set search_path = public as $$
 select organization_id from public.user_organizations
  where user_id=auth.uid() and revoked_at is null and (select public.fn_session_mfa_proven())
 union select (s->>'organization_id')::uuid from (select public.fn_support_context() s) c where s->>'status'='active';
$$;

create or replace function public.fn_user_role_in_org(p_org uuid)
returns text language sql stable security definer set search_path = public as $$
 with context as materialized (select public.fn_support_context() s)
 select case when s->>'status'='active' and (s->>'organization_id')::uuid=p_org
 then case when s->>'access_mode'='full' then 'admin' else 'viewer' end
 else (select role from public.user_organizations where user_id=auth.uid() and organization_id=p_org
        and revoked_at is null and public.fn_session_mfa_proven() limit 1) end
 from context;
$$;

-- Strict on purpose: a trusted device never opens platform power.
create or replace function public.fn_is_platform_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins pa
    where pa.user_id = auth.uid() and pa.revoked_at is null
      and (coalesce(auth.jwt()->>'aal','aal1') = 'aal2' or not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = pa.user_id and f.factor_type = 'totp' and f.status = 'verified')));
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
                    and (auth.jwt()->>'aal' = 'aal2' or not exists (select 1 from auth.mfa_factors f
                          where f.user_id = u.user_id and f.factor_type = 'totp' and f.status = 'verified')
                         or public.fn_session_mfa_proven()))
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
                    and (auth.jwt()->>'aal' = 'aal2' or not exists (select 1 from auth.mfa_factors f
                          where f.user_id = u.user_id and f.factor_type = 'totp' and f.status = 'verified')
                         or public.fn_session_mfa_proven()))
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
                    and (auth.jwt()->>'aal' = 'aal2' or not exists (select 1 from auth.mfa_factors f
                          where f.user_id = u.user_id and f.factor_type = 'totp' and f.status = 'verified')
                         or public.fn_session_mfa_proven()))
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
                    and (auth.jwt()->>'aal' = 'aal2' or not exists (select 1 from auth.mfa_factors f
                          where f.user_id = u.user_id and f.factor_type = 'totp' and f.status = 'verified')
                         or public.fn_session_mfa_proven()))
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
-- only as strong as the password; without the factor they would read everything.
create or replace function public.fn_end_user_sessions(p_user uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  delete from auth.sessions where user_id = p_user;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.fn_end_user_sessions(uuid) from public, anon, authenticated;
grant execute on function public.fn_end_user_sessions(uuid) to service_role;

-- Asked once per statement, not once per message.
alter policy messages_select on public.messages using (
  (select public.fn_is_platform_admin())
  or exists (select 1 from public.conversations c where c.id = messages.conversation_id));

create index if not exists idx_recovery_code_hash on public.user_recovery_codes (code_hash) where used_at is null;

do $$ begin perform public.fn_apply_mfa_session_locks(); end $$;

notify pgrst, 'reload schema';
