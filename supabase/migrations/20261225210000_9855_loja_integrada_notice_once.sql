-- manifest: each Loja Integrada notice is stored once; repeated deliveries already stored leave the replay.
-- 9855: the same Loja Integrada notice, delivered twice, is stored once.
-- A resent notice repeats event, store, order and body, and its id ends with the hash of that body.
-- Only ids in that format are covered: the notices stored before it are left as they are.
-- The copy already handled is the one that stays; the others leave the replay queue.
with repeated as (
  select id, row_number() over (
    partition by organization_id, external_id order by (status = 'processed') desc, received_at, id) as n
  from public.webhook_events_log
  where provider = 'loja_integrada' and external_id ~ '#[0-9a-f]{16}$'
)
update public.webhook_events_log w
   set external_id = w.external_id || ':dup:' || w.id,
       status = case when w.status = 'received' then 'processed' else w.status end
from repeated r where r.id = w.id and r.n > 1;

create unique index if not exists uniq_webhook_events_log_loja_integrada
  on public.webhook_events_log (organization_id, external_id)
  where provider = 'loja_integrada' and external_id ~ '#[0-9a-f]{16}$';
