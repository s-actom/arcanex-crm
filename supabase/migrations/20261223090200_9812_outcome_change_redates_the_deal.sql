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
declare v_dated integer; v_cleared integer;
begin
  with proof as (
    select l.id, max(w.created_at) as won_at
      from public.crm_leads l
      join public.event_log x on x.organization_id = l.organization_id and x.event_type = 'lead.lost'
       and x.payload->>'lead_id' = l.id::text and x.created_at = l.closed_at
      join public.event_log w on w.organization_id = l.organization_id and w.event_type = 'lead.won'
       and w.payload->>'lead_id' = l.id::text and w.created_at > x.created_at
     where l.status = 'won'
     group by l.id
  )
  update public.crm_leads l set closed_at = p.won_at from proof p where l.id = p.id;
  get diagnostics v_dated = row_count;
  update public.crm_leads set lost_reason = null, lost_from_stage_id = null
   where status = 'won' and (lost_reason is not null or lost_from_stage_id is not null);
  get diagnostics v_cleared = row_count;
  raise notice '9812: % won deals re-dated, % loss leftovers cleared', v_dated, v_cleared;
end
$repair$;
