-- manifest: **A webhook source can no longer take the path token of a channel.** The token of a channel is readable by the session, and the source events route reads the raw archive by token.
--
-- The route also returns only the bodies of generic sources. Mirrored in the `supabase/baseline.sql` appendix.

create or replace function public.fn_webhook_source_token_reservado() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.channel_sessions c where c.webhook_path_token = new.path_token)
     or exists (select 1 from public.tenant_integrations i where i.webhook_path_token = new.path_token) then
    raise exception 'webhook_source_path_token_reserved' using errcode = '23505';
  end if;
  return new;
end $$;
revoke execute on function public.fn_webhook_source_token_reservado() from public, anon, authenticated;

drop trigger if exists trg_webhook_source_token_reservado on public.webhook_sources;
create trigger trg_webhook_source_token_reservado before insert or update of path_token on public.webhook_sources
  for each row execute function public.fn_webhook_source_token_reservado();
