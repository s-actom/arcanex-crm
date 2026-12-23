-- 9839 - large accounts finish in time, and the raw webhook log keeps nobody
-- manifest: **Large accounts finish in time, and an emptied webhook delivery keeps nobody.** The number inside the message id and the error text leaves with the body of the delivery (7 days, or the pass of an erasure).

-- ==== 1. The raw webhook log: an emptied delivery holds nobody ====
-- The 7-day retention and the pass of an erasure (9804) took the body and left the number inside the id the channel
-- gave the message (`false_<number>@c.us_<id>`) and, at times, in the error text, for the 90 days of the row. One rule
-- where a delivery is emptied, whoever empties it: the addresses go, the message id and the reason stay.
create or replace function public.fn_webhook_esvaziar_ao_fechar() returns trigger
language plpgsql set search_path = public as $$
begin
  new.raw_body := null; new.payload_parsed := null; new.headers := null; new.archived_at := coalesce(new.archived_at, now());
  new.external_id   := nullif(regexp_replace(new.external_id, '[^_]*@[^_]*', '', 'g'), '');
  new.error_message := regexp_replace(new.error_message, '\S*@\S*|\+?\d[\d ().-]{6,}\d', '[…]', 'g');
  return new;
end $$;
revoke execute on function public.fn_webhook_esvaziar_ao_fechar() from public, anon, authenticated;
create or replace trigger trg_webhook_esvaziar_ao_arquivar before update of archived_at on public.webhook_events_log
  for each row when (new.archived_at is not null and old.archived_at is null)
  execute function public.fn_webhook_esvaziar_ao_fechar();
-- Deliveries emptied before this rule: the trigger never sees them again.
update public.webhook_events_log
   set external_id = nullif(regexp_replace(external_id, '[^_]*@[^_]*', '', 'g'), ''),
       error_message = regexp_replace(error_message, '\S*@\S*|\+?\d[\d ().-]{6,}\d', '[…]', 'g')
 where archived_at is not null
   and (external_id like '%@%' or error_message ~ '@|\d[\d ().-]{6,}\d');

notify pgrst, 'reload schema';
