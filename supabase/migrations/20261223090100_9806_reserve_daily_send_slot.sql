-- manifest: **The number's daily cap is counted and taken in one step.** New `fn_reservar_envio` locks the number, counts the day's sends in `pacing_ledger` and inserts the row only while below the cap, so sends running at the same time cannot pass it together. Service role only. Idempotent; mirrored in the appendix of `supabase/baseline.sql`.

-- 9806_reserve_daily_send_slot
create or replace function public.fn_reservar_envio(
  p_organization_id uuid,
  p_channel_session_id uuid,
  p_desde timestamptz,
  p_teto integer
) returns uuid
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  -- Its own key: the agent holds the number's lock while it calls the channel.
  perform pg_advisory_xact_lock(hashtextextended('pacing_reserva:' || p_channel_session_id::text, 9806));
  if (select count(*) from public.pacing_ledger
       where organization_id = p_organization_id
         and channel_session_id = p_channel_session_id
         and not resposta
         and sent_at >= p_desde) >= p_teto then
    return null;
  end if;
  insert into public.pacing_ledger (organization_id, channel_session_id)
  values (p_organization_id, p_channel_session_id)
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.fn_reservar_envio(uuid, uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.fn_reservar_envio(uuid, uuid, timestamptz, integer) to service_role;
