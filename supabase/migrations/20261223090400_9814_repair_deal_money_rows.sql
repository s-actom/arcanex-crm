-- manifest: Repairs rows left by three money defects, only where nobody touched them since: recurring templates and deal currencies written in the wrong currency, and untouched proposal revisions that lost delivery time and payment terms.

-- Recurring template created by a win in the organization currency while the deal is in another.
-- 'BRL' deals are left out: it is also the column default, so it proves nothing. The template must
-- be provably untouched: no edit in the audit log, and name and day still the ones it was born with.
do $repair$
declare r record; v_rows integer := 0;
begin
  if to_regclass('public.recurring_entries') is null then return; end if;
  for r in
    select t.id, t.organization_id, l.id as lead_id, t.currency as old_currency, l.currency as new_currency
      from public.recurring_entries t
      join public.crm_leads l on l.id = t.crm_lead_id and l.organization_id = t.organization_id
      join public.organizations o on o.id = t.organization_id
     where l.currency <> 'BRL' and t.currency = o.currency and t.currency <> l.currency
       and t.amount_cents = l.recurring_value_cents and t.updated_at = t.created_at
       and (t.name = 'Recorrência do negócio' or t.name like 'Recorrência · %')
       and t.day_of_month = extract(day from l.created_at)::int
       and not exists (select 1 from public.financial_entries e where e.recurring_entry_id = t.id)
       and not exists (
         select 1 from public.api_audit_log g
          where g.organization_id = t.organization_id and g.resource_id = t.id
            and g.action like 'financeiro.catalogo%')
       -- a deal relabelled after the win says nothing about the currency the template was born in
       and not exists (
         select 1 from public.crm_lead_activities a
          where a.organization_id = l.organization_id and a.lead_id = l.id
            and a.created_at > t.created_at and a.payload::text ~ '"currency"')
  loop
    update public.recurring_entries set currency = r.new_currency where id = r.id;
    perform public.fn_repair_trace(r.organization_id, r.lead_id, 'recurring_entry', r.id, 'template_currency',
      jsonb_build_object('currency', r.old_currency), jsonb_build_object('currency', r.new_currency),
      r.old_currency || ' → ' || r.new_currency);
    v_rows := v_rows + 1;
  end loop;
  if v_rows > 0 then raise warning '9814: % recurring templates moved to the deal currency', v_rows; end if;
end
$repair$;

-- Deal that took the value of a sent proposal and kept its old currency.
do $repair$
declare r record; v_rows integer := 0;
begin
  for r in
    select distinct l.id, l.organization_id, l.currency as old_currency, p.moeda as new_currency
      from public.crm_leads l
      join public.crm_proposals p on p.lead_id = l.id and p.organization_id = l.organization_id
      join public.crm_lead_activities a
        on a.source_id = p.id and a.type = 'proposal_value_changed' and a.organization_id = p.organization_id
     where p.sent_at is not null
       and l.currency is distinct from p.moeda and l.value_cents = p.total_cents
       and not l.valor_pelas_vendas and l.recurring_value_cents is null
       -- the latest proposal that set the value, and nobody touched value or currency afterwards
       and not exists (
         select 1 from public.crm_lead_activities later
          where later.organization_id = l.organization_id and later.lead_id = l.id
            and later.created_at > a.created_at
            and (later.type = 'proposal_value_changed'
                 or later.payload::text ~ '"(currency|value_cents)"'))
  loop
    update public.crm_leads set currency = r.new_currency where id = r.id;
    perform public.fn_repair_trace(r.organization_id, r.id, 'crm_lead', r.id, 'deal_currency',
      jsonb_build_object('currency', r.old_currency), jsonb_build_object('currency', r.new_currency),
      concat_ws(' → ', r.old_currency, r.new_currency));
    v_rows := v_rows + 1;
  end loop;
  if v_rows > 0 then raise warning '9814: % deal currencies matched to the proposal that set the value', v_rows; end if;
end
$repair$;

-- A revision draft nobody edited is a plain copy of its parent, minus the two dropped fields.
do $repair$
declare r record; v_rows integer := 0;
begin
  for r in
    select v.id, v.organization_id, v.lead_id, p.prazo_dias_uteis, p.pagamento
      from public.crm_proposals v
      join public.crm_proposals p on v.substitui_id = p.id and v.organization_id = p.organization_id
     where v.status = 'rascunho' and v.revision = 1 and v.updated_at = v.created_at
       and v.prazo_dias_uteis is null and v.pagamento is null
       and (p.prazo_dias_uteis is not null or p.pagamento is not null)
  loop
    update public.crm_proposals set prazo_dias_uteis = r.prazo_dias_uteis, pagamento = r.pagamento where id = r.id;
    perform public.fn_repair_trace(r.organization_id, r.lead_id, 'crm_proposal', r.id, 'proposal_terms',
      jsonb_build_object('prazo_dias_uteis', null, 'pagamento', null),
      jsonb_build_object('prazo_dias_uteis', r.prazo_dias_uteis, 'pagamento', r.pagamento));
    v_rows := v_rows + 1;
  end loop;
  if v_rows > 0 then raise warning '9814: % revision drafts recovered delivery time and payment terms', v_rows; end if;
end
$repair$;

-- The factory referral rate went from 20% to 0%. An installation that already has referrals and
-- never saved a rate keeps seeing what it saw: 20% is written down. Decided once; the marker row
-- keeps a later update from writing it for referrals that arrive afterwards.
do $repair$
begin
  -- A stored rate the app cannot read used to be worth the 20% fallback. It would now be read as
  -- 0 without a word, so the 20% is written over it and whoever runs the update is told.
  with invalid as (
    select valor from public.platform_config
     where chave = 'COBRANCA_COMISSAO_INDICACAO_PERCENTUAL' and btrim(coalesce(valor, '')) !~ '^(100|0?[0-9]{1,2})$'
  ), fixed as (
    update public.platform_config c set valor = '20' from invalid
     where c.chave = 'COBRANCA_COMISSAO_INDICACAO_PERCENTUAL'
    returning invalid.valor as old
  )
  insert into public.api_audit_log (organization_id, action, resource_type, bypassed_rls, metadata)
  select null, 'data.repaired', 'platform_config', true,
    jsonb_build_object('reason', 'referral_rate_invalid', 'key', 'COBRANCA_COMISSAO_INDICACAO_PERCENTUAL',
      'before', old, 'after', '20')
    from fixed;
  if found then
    raise warning '9814: invalid referral commission stored; the 20 percent it was worth is kept, please check it';
  end if;
  if exists (select 1 from public.platform_config where chave = 'REPAIR_REFERRAL_RATE_DECIDED') then return; end if;
  if not exists (select 1 from public.platform_config where chave = 'COBRANCA_COMISSAO_INDICACAO_PERCENTUAL')
     and exists (select 1 from public.organizations where settings -> 'indicacao' is not null) then
    insert into public.platform_config (chave, valor) values ('COBRANCA_COMISSAO_INDICACAO_PERCENTUAL', '20');
    insert into public.api_audit_log (organization_id, action, resource_type, bypassed_rls, metadata)
    values (null, 'data.repaired', 'platform_config', true,
      jsonb_build_object('reason', 'referral_rate_kept', 'key', 'COBRANCA_COMISSAO_INDICACAO_PERCENTUAL',
        'before', null, 'after', '20'));
    raise warning '9814: referral commission of 20 percent written down for an installation that already had referrals';
  end if;
  insert into public.platform_config (chave, valor) values ('REPAIR_REFERRAL_RATE_DECIDED', '1');
end
$repair$;
