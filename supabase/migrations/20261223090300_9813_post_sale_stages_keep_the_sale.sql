-- manifest: In the stock order funnel a paid sale stays won while it moves through processing, shipping, delivery and after-sales. New organizations get it, untouched stock funnels are upgraded, and sales reopened by that move (or by archiving a final stage) are restored.

alter table public.crm_stages add column if not exists keeps_won boolean;
comment on column public.crm_stages.keeps_won is
  'Post-sale stage: a deal that is already won stays won when it enters. Never wins an open deal. NULL = never chosen.';

create or replace function public.fn_crm_lead_close_on_stage() returns trigger
    language plpgsql
    set search_path to 'public', 'pg_temp'
    as $$
declare
  v_is_won  boolean;
  v_is_lost boolean;
  v_keeps_won boolean;
begin
  if tg_op = 'UPDATE'
     and new.stage_id is not distinct from old.stage_id
     and new.status   is not distinct from old.status then
    return new;
  end if;

  select is_won, is_lost, keeps_won into v_is_won, v_is_lost, v_keeps_won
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
  elsif tg_op = 'UPDATE' and old.status = 'won' and v_keeps_won then
    -- Fulfilment after the sale (processing, shipped...) does not undo the sale.
    new.status := 'won';
    new.closed_at := coalesce(old.closed_at, now());
  else
    if tg_op = 'UPDATE' and old.status in ('won','lost') then
      new.status := 'open';
      new.closed_at := null;
      new.lost_from_stage_id := null;
    end if;
  end if;
  return new;
end$$;

-- Archiving a column: who goes where is decided here, over every deal in it, in one transaction.
-- Moves at most `p_limit` deals a call, so no request runs into the statement timeout; the column
-- is archived by the call that leaves it empty, and until then it stays on the board.
-- The funnel's columns are locked in one order, so two archivings take turns and neither can send
-- deals to a column the other is archiving. The stage row is then locked against moves into it,
-- and the deals of this part, so an outcome recorded meanwhile is seen. Closed deals keep their status and date: a sale goes to
-- the chosen destination only when that stage keeps the sale, otherwise to the won stage.
create or replace function public.fn_arquivar_etapa(
  p_org uuid, p_pipeline uuid, p_stage uuid, p_destination uuid, p_actor_kind text,
  p_limit integer default 500
) returns jsonb language plpgsql set search_path = public, pg_temp as $f$
declare
  v_won uuid;
  v_lost uuid;
  v_moved jsonb := '[]'::jsonb;
  v_part uuid[];
begin
  perform 1 from public.crm_stages
   where organization_id = p_org and pipeline_id = p_pipeline order by id for no key update;
  perform 1 from public.crm_stages
   where id = p_stage and organization_id = p_org and pipeline_id = p_pipeline for update;
  if not found then raise exception 'stage_not_found' using errcode = 'P0001'; end if;
  select array_agg(part.id) into v_part from (
    select id from public.crm_leads where organization_id = p_org and stage_id = p_stage
     limit p_limit for update) part;

  if exists (select 1 from public.crm_leads where organization_id = p_org and stage_id = p_stage) then
    if not exists (select 1 from public.crm_stages
       where id = p_destination and id <> p_stage and organization_id = p_org
         and pipeline_id = p_pipeline and not is_archived) then
      raise exception 'destination_required' using errcode = 'P0001';
    end if;
    select id into v_won from public.crm_stages where id = p_destination and keeps_won;
    if v_won is null then
      select id into v_won from public.crm_stages
       where organization_id = p_org and pipeline_id = p_pipeline and is_won and not is_archived and id <> p_stage
       order by position limit 1;
    end if;
    select id into v_lost from public.crm_stages
     where organization_id = p_org and pipeline_id = p_pipeline and is_lost and not is_archived and id <> p_stage
     order by position limit 1;
    if v_won is null and exists (select 1 from public.crm_leads
        where organization_id = p_org and stage_id = p_stage and status = 'won') then
      raise exception 'no_won_stage' using errcode = 'P0001';
    end if;
    if v_lost is null and exists (select 1 from public.crm_leads
        where organization_id = p_org and stage_id = p_stage and status = 'lost') then
      raise exception 'no_lost_stage' using errcode = 'P0001';
    end if;

    with moved as (
      update public.crm_leads
         set stage_id = case status when 'won' then v_won when 'lost' then v_lost else p_destination end
       where organization_id = p_org and stage_id = p_stage and id = any(v_part)
      returning id, contact_id, stage_id
    )
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'contact_id', contact_id, 'to', stage_id)), '[]'::jsonb)
      into v_moved from moved;
  end if;

  if exists (select 1 from public.crm_leads where organization_id = p_org and stage_id = p_stage) then
    return jsonb_build_object('moved', v_moved, 'done', false);
  end if;

  update public.crm_stages
     set is_archived = true, last_change_actor_kind = p_actor_kind, last_change_at = now()
   where id = p_stage and organization_id = p_org and pipeline_id = p_pipeline;
  if not found then raise exception 'stage_not_archived' using errcode = '42501'; end if;
  return jsonb_build_object('moved', v_moved, 'done', true);
end $f$;
revoke execute on function public.fn_arquivar_etapa(uuid, uuid, uuid, uuid, text, integer) from public, anon;
grant execute on function public.fn_arquivar_etapa(uuid, uuid, uuid, uuid, text, integer) to authenticated, service_role;

-- A new organization: the funnel was seeded a moment ago, so the slugs are enough.
-- The trigger name sorts after the funnel seed, which is what makes it run second.
create or replace function public.fn_seed_post_sale_stages() returns trigger
language plpgsql set search_path = public, pg_temp as $f$
begin
  update public.crm_stages s set keeps_won = true
    from public.crm_pipelines p
   where p.id = s.pipeline_id and p.organization_id = new.id and p.slug = 'pedidos'
     and s.organization_id = new.id
     and s.slug in ('em_separacao', 'enviado', 'entregue', 'pos_venda');
  return new;
end $f$;
revoke execute on function public.fn_seed_post_sale_stages() from public, anon, authenticated;
drop trigger if exists trg_seed_post_sale_stages on public.organizations;
create trigger trg_seed_post_sale_stages after insert on public.organizations
  for each row execute function public.fn_seed_post_sale_stages();

-- Existing organizations: only a funnel that is still exactly the stock one, stage by stage
-- (slug, name, won, lost, archived, order). A funnel the company changed is left alone.
with stock as (
  select p.id
    from public.crm_pipelines p
    join public.crm_stages s on s.pipeline_id = p.id
   where p.slug = 'pedidos' and p.name in ('Pedidos', 'Orders')
   group by p.id
  having array_agg(concat_ws('|', s.slug, s.name, s.is_won, s.is_lost, s.is_archived) order by s.position)
         in (array['carrinho_abandonado|Carrinho abandonado|f|f|f','aguardando_pagamento|Aguardando pagamento|f|f|f','pago|Pago|t|f|f','em_separacao|Em separação|f|f|f','enviado|Enviado|f|f|f','entregue|Entregue|f|f|f','pos_venda|Pós-venda|f|f|f','cancelado|Cancelado|f|t|f'],
           array['carrinho_abandonado|Carrito abandonado|f|f|f','aguardando_pagamento|Esperando pago|f|f|f','pago|Pagado|t|f|f','em_separacao|En preparación|f|f|f','enviado|Enviado|f|f|f','entregue|Entregado|f|f|f','pos_venda|Posventa|f|f|f','cancelado|Cancelado|f|t|f'],
           array['carrinho_abandonado|Abandoned cart|f|f|f','aguardando_pagamento|Awaiting payment|f|f|f','pago|Paid|t|f|f','em_separacao|Processing|f|f|f','enviado|Shipped|f|f|f','entregue|Delivered|f|f|f','pos_venda|After-sales|f|f|f','cancelado|Cancelled|f|t|f'])
)
update public.crm_stages s set keeps_won = true
  from stock
 where s.pipeline_id = stock.id and s.slug in ('em_separacao', 'enviado', 'entregue', 'pos_venda')
   and s.keeps_won is null;

-- A notice about money that needs checking is for whoever administers the company.
drop policy if exists agent_inbox_items_money_so_admin on public.agent_inbox_items;
create policy agent_inbox_items_money_so_admin on public.agent_inbox_items
  as restrictive for all
  using (coalesce(ref_kind, '') <> 'money_repair'
         or (select public.fn_is_platform_admin())
         or public.fn_role_at_least(organization_id, 'admin'));

-- Sales that were reopened without anyone reopening them. Proof, all required: the last outcome
-- event is a reopening that follows a win, and the move the app recorded on the timeline right
-- after it (within a minute) was either won stage -> post-sale stage (in post-sale ever since),
-- or the archiving of the stage it was won in (not moved since).
-- The restored events are marked done, so no automation fires for a sale that is old news.
do $repair$
declare
  r record;
  v_done integer := 0;
  v_won_stage uuid;
  v_after record;
  v_differ text[] := '{}';
  v_notice jsonb := '[]'::jsonb;
begin
  for r in
    with outcome as (
      select e.organization_id, e.payload->>'lead_id' as lead_id, e.event_type, e.created_at,
             lag(e.event_type) over w as prev_type, lag(e.created_at) over w as prev_at,
             lag(e.payload->>'value_cents') over w as prev_value,
             lead(e.event_type) over w as next_type
        from public.event_log e
       where e.event_type in ('lead.won', 'lead.lost', 'lead.reopened')
      window w as (partition by e.organization_id, e.payload->>'lead_id' order by e.created_at)
    )
    select l.id, l.organization_id, l.title, l.pipeline_id, l.stage_id, l.closed_at, re.prev_at as won_at,
           re.prev_value::bigint as won_value, l.value_cents, l.currency, l.lost_reason,
           (cur.keeps_won and src.is_won and dst.keeps_won) as post_sale
      from outcome re
      join public.crm_leads l
        on l.organization_id = re.organization_id and l.id::text = re.lead_id and l.status = 'open'
      join lateral (
        select a.payload, a.created_at from public.crm_lead_activities a
         where a.organization_id = l.organization_id and a.lead_id = l.id and a.type = 'stage_changed'
           and a.created_at >= re.created_at and a.created_at < re.created_at + interval '1 minute'
         order by a.created_at limit 1
      ) mv on true
      join public.crm_stages src on src.id::text = mv.payload->>'from_stage_id'
      join public.crm_stages dst on dst.id::text = mv.payload->>'to_stage_id'
      join public.crm_stages cur on cur.id = l.stage_id
     where re.event_type = 'lead.reopened' and re.prev_type = 'lead.won' and re.next_type is null
       and (
         (cur.keeps_won and src.is_won and dst.keeps_won and not exists (
            select 1 from public.crm_lead_activities later
              join public.crm_stages s on s.id::text = later.payload->>'to_stage_id'
             where later.organization_id = l.organization_id and later.lead_id = l.id
               and later.type = 'stage_changed' and later.created_at > mv.created_at
               and s.keeps_won is not true))
         or (mv.payload->>'stage_archived' = 'true' and src.is_archived and l.stage_id = dst.id
             and not exists (
               select 1 from public.crm_lead_activities later
                where later.organization_id = l.organization_id and later.lead_id = l.id
                  and later.type = 'stage_changed' and later.created_at > mv.created_at))
       )
  loop
    if r.post_sale then
      update public.crm_leads set status = 'won', closed_at = r.won_at, lost_reason = null
       where id = r.id;
    else
      select id into v_won_stage from public.crm_stages
       where pipeline_id = r.pipeline_id and is_won and not is_archived;
      continue when v_won_stage is null;
      update public.crm_leads set stage_id = v_won_stage, closed_at = r.won_at where id = r.id;
    end if;
    select status, stage_id, closed_at, value_cents, currency into v_after from public.crm_leads where id = r.id;
    perform public.fn_repair_trace(r.organization_id, r.id, 'crm_lead', r.id, 'sale_restored',
      jsonb_build_object('status', 'open', 'stage_id', r.stage_id, 'closed_at', r.closed_at, 'lost_reason', r.lost_reason),
      jsonb_build_object('status', v_after.status, 'stage_id', v_after.stage_id, 'closed_at', v_after.closed_at,
        'value_cents', v_after.value_cents, 'currency', v_after.currency),
      -- The value is never written over: whoever edited it stays, and the won one is shown beside it.
      concat_ws('; ',
        concat_ws(' ', to_char(v_after.value_cents / 100.0, 'FM999999999990.00'), v_after.currency),
        -- The win did not record its currency: the deal's current one may not be it.
        case when r.won_value is distinct from v_after.value_cents then
          public.fn_repair_text(r.organization_id, 'won_value') || ': '
            || to_char(r.won_value / 100.0, 'FM999999999990.00')
            || ' (' || public.fn_repair_text(r.organization_id, 'currency_unknown') || ')' end,
        public.fn_repair_text(r.organization_id, 'sale_month') || ': '
          || to_char(public.fn_dia_civil_da_organizacao(r.organization_id, r.won_at), 'MM/YYYY')));
    if r.won_value is distinct from v_after.value_cents then
      v_differ := v_differ || format('%s (won %s, now %s %s)', r.id,
        coalesce(to_char(r.won_value / 100.0, 'FM999999999990.00'), '-'),
        coalesce(to_char(v_after.value_cents / 100.0, 'FM999999999990.00'), '-'), v_after.currency);
      v_notice := v_notice || jsonb_build_object('org', r.organization_id, 'lead', r.id);
    end if;
    update public.event_log set status = 'done', updated_at = now()
     where organization_id = r.organization_id and payload->>'lead_id' = r.id::text
       and event_type in ('lead.won', 'lead.stage_changed') and created_at = now() and status = 'pending';
    v_done := v_done + 1;
  end loop;
  if v_done > 0 then raise warning '9813: % reopened sales restored', v_done; end if;
  if cardinality(v_differ) > 0 then
    raise warning '9813: value differs from the value won, please check: %', array_to_string(v_differ, ', ');
  end if;
  -- In the app, for whoever administers each company: it stays until someone closes it.
  -- Only ids in `negocios` (at most 200 each, what the Central reads): titles carry people's names,
  -- and this text would keep them after an erasure.
  insert into public.agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, negocios)
  select org, 'other', 'warn', public.fn_repair_text(org, 'differs_title'),
         public.fn_repair_text(org, 'differs_body'), 'money_repair',
         jsonb_agg(jsonb_build_object('id', lead) order by lead)
    from (select (item ->> 'org')::uuid as org, item ->> 'lead' as lead,
                 (row_number() over (partition by item ->> 'org' order by item ->> 'lead') - 1) / 200 as part
            from jsonb_array_elements(v_notice) item) n
   group by org, part;
  -- A notice written with titles by an earlier build of this repair is rewritten the same way.
  update public.agent_inbox_items i
     set body = public.fn_repair_text(i.organization_id, 'differs_body'),
         negocios = coalesce((
           select jsonb_agg(jsonb_build_object('id', x.lead_id))
             from (select distinct a.lead_id from public.crm_lead_activities a
                    where a.organization_id = i.organization_id and a.type = 'data_repaired'
                      and a.payload->>'repair' = 'sale_restored'
                      and a.reason like '%' || public.fn_repair_text(i.organization_id, 'won_value') || ': %'
                    limit 200) x), '[]'::jsonb)
   where i.ref_kind = 'money_repair' and i.negocios = '[]'::jsonb
     and i.body is distinct from public.fn_repair_text(i.organization_id, 'differs_body');
end
$repair$;
