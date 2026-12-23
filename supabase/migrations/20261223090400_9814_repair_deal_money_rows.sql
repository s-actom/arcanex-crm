-- manifest: Repairs rows left by three money defects, only where nobody touched them since: recurring templates and deal currencies written in the wrong currency, and untouched proposal revisions that lost delivery time and payment terms.

-- Recurring template created by a win in the organization currency while the deal is in another.
-- 'BRL' deals are left out: it is also the column default, so it proves nothing.
do $repair$
declare v_rows integer;
begin
  if to_regclass('public.recurring_entries') is null then return; end if;
  update public.recurring_entries r set currency = l.currency
    from public.crm_leads l, public.organizations o
   where r.crm_lead_id = l.id and r.organization_id = l.organization_id and o.id = r.organization_id
     and l.currency <> 'BRL' and r.currency = o.currency and r.currency <> l.currency
     and r.amount_cents = l.recurring_value_cents and r.updated_at = r.created_at
     and not exists (select 1 from public.financial_entries e where e.recurring_entry_id = r.id)
     -- a deal relabelled after the win says nothing about the currency the template was born in
     and not exists (
       select 1 from public.crm_lead_activities a
        where a.organization_id = l.organization_id and a.lead_id = l.id
          and a.created_at > r.created_at and a.payload::text ~ '"currency"');
  get diagnostics v_rows = row_count;
  raise notice '9814: % recurring templates moved to the deal currency', v_rows;
end
$repair$;

-- Deal that took the value of a sent proposal and kept its old currency.
do $repair$
declare v_rows integer;
begin
  update public.crm_leads l set currency = p.moeda
    from public.crm_proposals p
    join public.crm_lead_activities a
      on a.source_id = p.id and a.type = 'proposal_value_changed' and a.organization_id = p.organization_id
   where p.lead_id = l.id and p.organization_id = l.organization_id and p.sent_at is not null
     and l.currency is distinct from p.moeda and l.value_cents = p.total_cents
     and not l.valor_pelas_vendas and l.recurring_value_cents is null
     -- the latest proposal that set the value, and nobody touched value or currency afterwards
     and not exists (
       select 1 from public.crm_lead_activities later
        where later.organization_id = l.organization_id and later.lead_id = l.id
          and later.created_at > a.created_at
          and (later.type = 'proposal_value_changed'
               or later.payload::text ~ '"(currency|value_cents)"'));
  get diagnostics v_rows = row_count;
  raise notice '9814: % deal currencies matched to the proposal that set the value', v_rows;
end
$repair$;

-- A revision draft nobody edited is a plain copy of its parent, minus the two dropped fields.
do $repair$
declare v_rows integer;
begin
  update public.crm_proposals v
     set prazo_dias_uteis = p.prazo_dias_uteis, pagamento = p.pagamento
    from public.crm_proposals p
   where v.substitui_id = p.id and v.organization_id = p.organization_id
     and v.status = 'rascunho' and v.revision = 1 and v.updated_at = v.created_at
     and v.prazo_dias_uteis is null and v.pagamento is null
     and (p.prazo_dias_uteis is not null or p.pagamento is not null);
  get diagnostics v_rows = row_count;
  raise notice '9814: % revision drafts recovered delivery time and payment terms', v_rows;
end
$repair$;
