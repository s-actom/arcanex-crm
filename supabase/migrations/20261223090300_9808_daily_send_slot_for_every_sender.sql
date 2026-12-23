-- manifest: **Every sender takes its slot of the number's daily cap the same way.** `fn_reservar_envio` also takes several slots at once (a broadcast list), idempotently by lot, and counts only first approaches when the number's cap does. Replaces the four-argument function of 9806. Service role only; mirrored in the appendix of `supabase/baseline.sql`.

-- 9808_daily_send_slot_for_every_sender
-- The four-argument shape of 9806 is replaced; the extra arguments have defaults.
drop function if exists public.fn_reservar_envio(uuid, uuid, timestamptz, integer);
create or replace function public.fn_reservar_envio(
  p_organization_id uuid,
  p_channel_session_id uuid,
  p_desde timestamptz,
  p_teto integer,
  p_quantas integer default 1,
  p_lote text default null,
  p_so_abordagem boolean default false
) returns uuid
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_ids uuid[];
begin
  -- Its own key: the agent holds the number's lock while it calls the channel.
  perform pg_advisory_xact_lock(hashtextextended('pacing_reserva:' || p_channel_session_id::text, 9806));
  -- With a lot the ids are the ones `recordSends` derives, so a repeat adds nothing.
  select array_agg(case when p_lote is null then gen_random_uuid() else md5(p_lote || ':' || n)::uuid end order by n)
    into v_ids
    from generate_series(1, p_quantas) n;
  if (select count(*) from public.pacing_ledger
       where organization_id = p_organization_id
         and channel_session_id = p_channel_session_id
         and not resposta
         and (not p_so_abordagem or abordagem)
         and sent_at >= p_desde
         and id <> all(v_ids)) + p_quantas > p_teto then
    return null;
  end if;
  insert into public.pacing_ledger (id, organization_id, channel_session_id)
  select i, p_organization_id, p_channel_session_id from unnest(v_ids) i
  on conflict (id) do nothing;
  return v_ids[1];
end;
$$;

revoke all on function public.fn_reservar_envio(uuid, uuid, timestamptz, integer, integer, text, boolean) from public, anon, authenticated;
grant execute on function public.fn_reservar_envio(uuid, uuid, timestamptz, integer, integer, text, boolean) to service_role;
