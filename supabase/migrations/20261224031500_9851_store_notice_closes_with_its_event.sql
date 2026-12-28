-- 9851 — a store notice (Yampi, Loja Integrada) stays `received` while its event is unfinished.
--
-- The consumer reads the body from `webhook_events_log`. The LGPD archive wipe treats a
-- `received` line as pending, so the body survives until the event ends; the status change
-- below then closes the line, and `trg_webhook_esvaziar_ao_fechar` empties it if flagged.
create or replace function public.fn_close_store_notice() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.webhook_events_log
     set status = case new.status when 'done' then 'processed' else 'dead' end
   where organization_id = new.organization_id
     -- the column, not the payload: a malformed payload id would abort the event's own update
     and id = new.entity_id
     and provider in ('yampi', 'loja_integrada')
     and status = 'received';
  return null;
end $$;
revoke execute on function public.fn_close_store_notice() from public, anon, authenticated;

create or replace trigger trg_close_store_notice after update of status on public.event_log
  for each row when (new.status in ('done', 'dead')
                     and new.entity_kind in ('yampi_webhook', 'loja_integrada_webhook'))
  execute function public.fn_close_store_notice();

-- The replay queue of the store notices (`webhook-replay` cron and its idle-floor signal).
create index if not exists idx_webhook_events_log_store_replay on public.webhook_events_log (received_at)
  where status = 'received' and attempts >= 1 and error_message is null;

-- The Yampi worker asks whether an order already raised its trigger.
create index if not exists idx_event_log_order_trigger on public.event_log (organization_id, (payload->>'order_id'))
  where event_type in ('order.created', 'order.paid');
