-- manifest: **Second factor codes can no longer be guessed without end.** After five wrong codes in five minutes an account waits out the window, whatever address the tries come from; the sign-in service asks the database before answering. Idempotent, mirrored in the baseline appendix.
-- 9846 - second factor attempt brake, per account
create table if not exists public.auth_mfa_attempts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  failures int not null default 0,
  window_started_at timestamptz not null default now()
);
alter table public.auth_mfa_attempts enable row level security;
revoke all on public.auth_mfa_attempts from public, anon, authenticated;
grant select, insert, update, delete on public.auth_mfa_attempts to service_role;

-- GoTrue calls this before answering a TOTP or phone code. An `error` object fails the attempt
-- with that status. Never answer `{"decision":"reject"}` here: GoTrue then signs the account out
-- everywhere, which hands whoever knows the password a way to keep throwing the owner out.
-- Five wrong codes in five minutes; tries made while locked do not extend the window.
create or replace function public.fn_mfa_verification_attempt(event jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := (event ->> 'user_id')::uuid;
  v_failures int;
  v_started timestamptz;
begin
  insert into public.auth_mfa_attempts (user_id) values (v_user) on conflict (user_id) do nothing;
  -- The row lock serialises parallel guesses against one account.
  select failures, window_started_at into v_failures, v_started
    from public.auth_mfa_attempts where user_id = v_user for update;
  if v_started <= now() - interval '5 minutes' then
    v_failures := 0;
  end if;
  if v_failures >= 5 then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 429, 'message', 'Too many wrong codes. Wait 5 minutes and try again.'));
  end if;
  if (event ->> 'valid')::boolean then
    update public.auth_mfa_attempts set failures = 0 where user_id = v_user;
  else
    update public.auth_mfa_attempts
       set failures = v_failures + 1,
           window_started_at = case when v_failures = 0 then now() else v_started end
     where user_id = v_user;
  end if;
  return jsonb_build_object('decision', 'continue');
end;
$$;

revoke execute on function public.fn_mfa_verification_attempt(jsonb) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    grant usage on schema public to supabase_auth_admin;
    grant execute on function public.fn_mfa_verification_attempt(jsonb) to supabase_auth_admin;
  end if;
end $$;
