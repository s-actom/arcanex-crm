-- manifest: **Strangers can no longer lock the owner out from a network already used.** A new table remembers, as an HMAC and for 90 days, the networks an account completed a sign-in from; a new password, "sign out everywhere" and removal from a company forget them. Idempotent, mirrored in the baseline appendix.
-- 9843 - known sign-in networks
-- Networks an account has already completed a sign-in from. The login limits let them through
-- while strangers share one ceiling. Only an HMAC of the network is stored, never the address.
create table if not exists public.auth_known_networks (
  user_id uuid not null references auth.users (id) on delete cascade,
  network_hash text not null,
  expires_at timestamptz not null,
  primary key (user_id, network_hash)
);
alter table public.auth_known_networks enable row level security;
revoke all on public.auth_known_networks from public, anon, authenticated;
grant select, insert, update, delete on public.auth_known_networks to service_role;

create or replace function public.fn_network_is_known(p_email text, p_hash text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.auth_known_networks n join auth.users u on u.id = n.user_id
     where lower(u.email) = lower(p_email) and n.network_hash = p_hash and n.expires_at > now());
$$;

create or replace function public.fn_remember_network(p_user uuid, p_hash text)
returns void language sql security definer set search_path = public, pg_temp as $$
  delete from public.auth_known_networks where user_id = p_user and expires_at <= now();
  insert into public.auth_known_networks (user_id, network_hash, expires_at)
  values (p_user, p_hash, now() + interval '90 days')
  on conflict (user_id, network_hash) do update set expires_at = excluded.expires_at;
$$;

-- A new password, or a person removed from a company, forgets every network.
create or replace function public.fn_forget_known_networks()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from public.auth_known_networks
   where user_id = (to_jsonb(old) ->> case when tg_table_schema = 'auth' then 'id' else 'user_id' end)::uuid;
  return null;
end;
$$;

revoke execute on function public.fn_network_is_known(text, text) from public, anon, authenticated;
revoke execute on function public.fn_remember_network(uuid, text) from public, anon, authenticated;
revoke execute on function public.fn_forget_known_networks() from public, anon, authenticated;
grant execute on function public.fn_network_is_known(text, text) to service_role;
grant execute on function public.fn_remember_network(uuid, text) to service_role;

-- Compared through jsonb so the trigger does not depend on GoTrue's column list.
drop trigger if exists trg_forget_known_networks_password on auth.users;
create trigger trg_forget_known_networks_password after update on auth.users for each row
  when (to_jsonb(old) ->> 'encrypted_password' is distinct from to_jsonb(new) ->> 'encrypted_password')
  execute function public.fn_forget_known_networks();
drop trigger if exists trg_forget_known_networks_removed on public.user_organizations;
create trigger trg_forget_known_networks_removed after delete on public.user_organizations for each row
  execute function public.fn_forget_known_networks();
drop trigger if exists trg_forget_known_networks_revoked on public.user_organizations;
create trigger trg_forget_known_networks_revoked after update of revoked_at on public.user_organizations for each row
  when (old.revoked_at is null and new.revoked_at is not null)
  execute function public.fn_forget_known_networks();
