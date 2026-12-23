-- manifest: A deal that changes outcome is dated at the change, and a won deal drops the loss reason it carried from an earlier loss.

create or replace function public.fn_crm_lead_close_on_stage() returns trigger
    language plpgsql
    set search_path to 'public', 'pg_temp'
    as $$
declare
  v_is_won  boolean;
  v_is_lost boolean;
begin
  if tg_op = 'UPDATE'
     and new.stage_id is not distinct from old.stage_id
     and new.status   is not distinct from old.status then
    return new;
  end if;

  select is_won, is_lost into v_is_won, v_is_lost
    from public.crm_stages where id = new.stage_id;

  if v_is_won then
    new.status := 'won';
    -- Changing outcome dates the new outcome, unless the writer sent a date of its own.
    if tg_op = 'UPDATE' and old.status is distinct from 'won'
       and new.closed_at is not distinct from old.closed_at then
      new.closed_at := now();
    end if;
    new.closed_at := coalesce(new.closed_at, now());
    -- A won deal has no loss reason and no stage it was lost from.
    new.lost_reason := null;
    new.lost_from_stage_id := null;
  elsif v_is_lost then
    new.status := 'lost';
    if tg_op = 'UPDATE' and old.status is distinct from 'lost'
       and new.closed_at is not distinct from old.closed_at then
      new.closed_at := now();
    end if;
    new.closed_at := coalesce(new.closed_at, now());
    -- Only on the transition: a lost card dragged between loss stages keeps the
    -- open stage it really died in (#1537).
    if tg_op = 'UPDATE' and old.status is distinct from 'lost' then
      new.lost_from_stage_id := coalesce(new.lost_from_stage_id, old.stage_id);
    end if;
  else
    if tg_op = 'UPDATE' and old.status in ('won','lost') then
      new.status := 'open';
      new.closed_at := null;
      new.lost_from_stage_id := null;
    end if;
  end if;
  return new;
end$$;

-- The column is created by a later block of the baseline on a fresh install.
alter table public.crm_leads add column if not exists lost_from_stage_id uuid;

-- Existing rows. A won deal with a loss reason or a loss origin was certainly lost before.
-- Its date is corrected only when the events prove it: `closed_at` still equals the moment of a
-- recorded loss and a later win was recorded. Everything else keeps its date.
do $repair$
declare r record; v_won integer := 0; v_lost integer := 0; v_cleared integer := 0; v_unproven integer;
begin
  -- Won after a loss, still carrying the date of the loss.
  for r in
    select l.id, l.organization_id, l.closed_at, max(w.created_at) as at
      from public.crm_leads l
      join public.event_log x on x.organization_id = l.organization_id and x.event_type = 'lead.lost'
       and x.payload->>'lead_id' = l.id::text and x.created_at = l.closed_at
      join public.event_log w on w.organization_id = l.organization_id and w.event_type = 'lead.won'
       and w.payload->>'lead_id' = l.id::text and w.created_at > x.created_at
     where l.status = 'won'
     group by l.id
  loop
    update public.crm_leads set closed_at = r.at where id = r.id;
    perform public.fn_repair_trace(r.organization_id, r.id, 'crm_lead', r.id, 'won_date',
      jsonb_build_object('closed_at', r.closed_at), jsonb_build_object('closed_at', r.at));
    v_won := v_won + 1;
  end loop;

  -- Lost after a win, still carrying the date of the win.
  for r in
    select l.id, l.organization_id, l.closed_at, max(x.created_at) as at
      from public.crm_leads l
      join public.event_log w on w.organization_id = l.organization_id and w.event_type = 'lead.won'
       and w.payload->>'lead_id' = l.id::text and w.created_at = l.closed_at
      join public.event_log x on x.organization_id = l.organization_id and x.event_type = 'lead.lost'
       and x.payload->>'lead_id' = l.id::text and x.created_at > w.created_at
     where l.status = 'lost'
     group by l.id
  loop
    update public.crm_leads set closed_at = r.at where id = r.id;
    perform public.fn_repair_trace(r.organization_id, r.id, 'crm_lead', r.id, 'lost_date',
      jsonb_build_object('closed_at', r.closed_at), jsonb_build_object('closed_at', r.at));
    v_lost := v_lost + 1;
  end loop;

  -- What the events cannot prove stays as it is, and is counted.
  select count(*) into v_unproven from public.crm_leads l
   where l.status in ('won', 'lost')
     -- A sale restored by 9813 keeps its original date on purpose.
     and not exists (select 1 from public.crm_lead_activities a
       where a.organization_id = l.organization_id and a.lead_id = l.id
         and a.type = 'data_repaired' and a.payload->>'repair' = 'sale_restored')
     and l.closed_at < (
     select max(e.created_at) from public.event_log e
      where e.organization_id = l.organization_id and e.payload->>'lead_id' = l.id::text
        and e.event_type = 'lead.' || l.status);

  -- A won deal has no loss reason. The value removed stays on the timeline and in the audit log.
  for r in
    select id, organization_id, lost_reason, lost_from_stage_id from public.crm_leads
     where status = 'won' and (lost_reason is not null or lost_from_stage_id is not null)
  loop
    update public.crm_leads set lost_reason = null, lost_from_stage_id = null where id = r.id;
    perform public.fn_repair_trace(r.organization_id, r.id, 'crm_lead', r.id, 'loss_leftover',
      jsonb_build_object('lost_reason', r.lost_reason, 'lost_from_stage_id', r.lost_from_stage_id),
      jsonb_build_object('lost_reason', null, 'lost_from_stage_id', null), r.lost_reason);
    v_cleared := v_cleared + 1;
  end loop;

  if v_won + v_lost + v_cleared + v_unproven > 0 then
    raise warning '9812: % won and % lost dates corrected, % loss leftovers cleared, % dates older than the last outcome left unproven',
      v_won, v_lost, v_cleared, v_unproven;
  end if;
end
$repair$;
