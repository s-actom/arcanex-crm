-- manifest: A fully discounted sale records no revenue (it used to book 1 cent to satisfy the positive-amount check), and the 1-cent entries already booked get a counter-entry.

-- The trail of a data repair: one audit row per record with what was there and what is there now,
-- and a line on the deal's timeline, in the company's language, saying what changed and why.
create or replace function public.fn_repair_text(p_org uuid, p_code text)
returns text language sql stable security definer set search_path = public, pg_temp as $f$
  select coalesce(t.m ->> coalesce((select locale from public.organizations where id = p_org), 'pt-BR'), t.m ->> 'en')
    from (values
      ('zero_sale_entry', '{"pt-BR": "Correção: venda totalmente descontada", "pt-PT": "Correção: venda totalmente descontada", "en": "Correction: fully discounted sale", "es": "Corrección: venta totalmente descontada", "fr": "Correction : vente entièrement remisée", "tr": "Düzeltme: tamamı indirimli satış", "zh-CN": "更正：全额折扣的销售"}'::jsonb),
      ('won_date', '{"pt-BR": "Data do ganho corrigida: era a data de uma perda anterior", "pt-PT": "Data do ganho corrigida: era a data de uma perda anterior", "en": "Won date corrected: it was the date of an earlier loss", "es": "Fecha de ganancia corregida: era la de una pérdida anterior", "fr": "Date du gain corrigée : c’était celle d’une perte antérieure", "tr": "Kazanım tarihi düzeltildi: önceki bir kaybın tarihiydi", "zh-CN": "已更正成交日期：原为此前流失的日期"}'::jsonb),
      ('lost_date', '{"pt-BR": "Data da perda corrigida: era a data de um ganho anterior", "pt-PT": "Data da perda corrigida: era a data de um ganho anterior", "en": "Lost date corrected: it was the date of an earlier win", "es": "Fecha de pérdida corregida: era la de una ganancia anterior", "fr": "Date de la perte corrigée : c’était celle d’un gain antérieur", "tr": "Kayıp tarihi düzeltildi: önceki bir kazanımın tarihiydi", "zh-CN": "已更正流失日期：原为此前成交的日期"}'::jsonb),
      ('loss_leftover', '{"pt-BR": "Motivo de uma perda anterior retirado desta venda ganha", "pt-PT": "Motivo de uma perda anterior retirado desta venda ganha", "en": "Reason of an earlier loss removed from this won sale", "es": "Motivo de una pérdida anterior retirado de esta venta ganada", "fr": "Motif d’une perte antérieure retiré de cette vente gagnée", "tr": "Önceki kaybın nedeni bu kazanılan satıştan kaldırıldı", "zh-CN": "已从该成交记录中移除此前的流失原因"}'::jsonb),
      ('sale_restored', '{"pt-BR": "Venda reposta: uma mudança de etapa a tinha reaberto. Valor atual", "pt-PT": "Venda reposta: uma mudança de etapa tinha-a reaberto. Valor atual", "en": "Sale restored: a stage change had reopened it. Current value", "es": "Venta restaurada: un cambio de etapa la había reabierto. Valor actual", "fr": "Vente rétablie : un changement d’étape l’avait rouverte. Valeur actuelle", "tr": "Satış geri yüklendi: bir aşama değişikliği onu yeniden açmıştı. Güncel değer", "zh-CN": "已恢复成交：阶段变更曾将其重新打开。当前金额"}'::jsonb),
      ('won_value', '{"pt-BR": "Ganha por", "pt-PT": "Ganha por", "en": "Won at", "es": "Ganada por", "fr": "Gagnée à", "tr": "Kazanıldığı değer", "zh-CN": "成交金额"}'::jsonb),
      ('currency_unknown', '{"pt-BR": "moeda não registada", "pt-PT": "moeda não registada", "en": "currency not recorded", "es": "moneda no registrada", "fr": "devise non enregistrée", "tr": "para birimi kaydedilmemiş", "zh-CN": "未记录币种"}'::jsonb),
      ('no_value', '{"pt-BR": "sem valor", "pt-PT": "sem valor", "en": "no value", "es": "sin valor", "fr": "sans valeur", "tr": "değer yok", "zh-CN": "无金额"}'::jsonb),
      ('current_value', '{"pt-BR": "Valor atual", "pt-PT": "Valor atual", "en": "Current value", "es": "Valor actual", "fr": "Valeur actuelle", "tr": "Güncel değer", "zh-CN": "当前金额"}'::jsonb),
      ('differs_body', '{"pt-BR": "O valor destas vendas é diferente do valor com que foram ganhas. Abra cada uma: o histórico mostra os dois.", "pt-PT": "O valor destas vendas é diferente do valor com que foram ganhas. Abra cada uma: o histórico mostra os dois.", "en": "The value of these sales differs from the value they were won at. Open each one: its history shows both.", "es": "El valor de estas ventas difiere del valor con el que se ganaron. Abra cada una: el historial muestra ambos.", "fr": "La valeur de ces ventes diffère de celle à laquelle elles ont été gagnées. Ouvrez chacune : l’historique montre les deux.", "tr": "Bu satışların değeri, kazanıldıkları değerden farklı. Her birini açın: geçmişinde ikisi de görünür.", "zh-CN": "这些成交的当前金额与成交时的金额不同。请逐一打开：历史记录中两者都有显示。"}'::jsonb),
      ('differs_title', '{"pt-BR": "Vendas repostas: confira o valor", "pt-PT": "Vendas repostas: confirme o valor", "en": "Restored sales: check the value", "es": "Ventas restauradas: revise el valor", "fr": "Ventes rétablies : vérifiez la valeur", "tr": "Geri yüklenen satışlar: değeri kontrol edin", "zh-CN": "已恢复的成交：请核对金额"}'::jsonb),
      ('sale_month', '{"pt-BR": "Mês", "pt-PT": "Mês", "en": "Month", "es": "Mes", "fr": "Mois", "tr": "Ay", "zh-CN": "月份"}'::jsonb),
      ('template_currency', '{"pt-BR": "Moeda da cobrança recorrente corrigida", "pt-PT": "Moeda da cobrança recorrente corrigida", "en": "Currency of the recurring charge corrected", "es": "Moneda del cobro recurrente corregida", "fr": "Devise de la facturation récurrente corrigée", "tr": "Yinelenen tahsilatın para birimi düzeltildi", "zh-CN": "已更正周期性收款的币种"}'::jsonb),
      ('deal_currency', '{"pt-BR": "Moeda do negócio corrigida para a da proposta enviada", "pt-PT": "Moeda do negócio corrigida para a da proposta enviada", "en": "Deal currency corrected to the one of the sent proposal", "es": "Moneda del negocio corregida a la de la propuesta enviada", "fr": "Devise de l’affaire alignée sur la proposition envoyée", "tr": "Fırsatın para birimi gönderilen teklife göre düzeltildi", "zh-CN": "已将商机币种更正为已发送报价的币种"}'::jsonb),
      ('proposal_terms', '{"pt-BR": "Prazo e pagamento recuperados da proposta anterior", "pt-PT": "Prazo e pagamento recuperados da proposta anterior", "en": "Delivery time and payment terms recovered from the previous proposal", "es": "Plazo y pago recuperados de la propuesta anterior", "fr": "Délai et paiement récupérés de la proposition précédente", "tr": "Teslim süresi ve ödeme koşulları önceki tekliften geri alındı", "zh-CN": "已从上一版报价恢复交期和付款条件"}'::jsonb),
      ('foreign_line', '{"pt-BR": "Linha de outra empresa retirada de uma comanda", "pt-PT": "Linha de outra empresa retirada de uma comanda", "en": "Line of another company removed from a sale", "es": "Línea de otra empresa retirada de una venta", "fr": "Ligne d’une autre entreprise retirée d’une vente", "tr": "Başka şirkete ait satır satıştan kaldırıldı", "zh-CN": "已从销售单中移除其他公司的明细"}'::jsonb)
    ) as t(code, m)
   where t.code = p_code
$f$;
revoke execute on function public.fn_repair_text(uuid, text) from public, anon, authenticated;

create or replace function public.fn_repair_trace(
  p_org uuid, p_lead uuid, p_resource_type text, p_resource_id uuid,
  p_code text, p_before jsonb, p_after jsonb, p_detail text default null
) returns void language plpgsql security definer set search_path = public, pg_temp as $f$
declare v_last timestamptz;
begin
  insert into public.api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
  values (p_org, 'data.repaired', p_resource_type, p_resource_id, true,
          jsonb_build_object('reason', p_code, 'before', p_before, 'after', p_after));
  if p_lead is null then return; end if;
  select last_activity_at into v_last from public.crm_leads where id = p_lead and organization_id = p_org;
  if not found then return; end if;
  -- `reason` is the sentence the timeline shows.
  insert into public.crm_lead_activities
    (organization_id, lead_id, source_module, source_id, type, actor_kind, reason, payload)
  values (p_org, p_lead, 'system', p_resource_id, 'data_repaired', 'system',
          concat_ws(': ', public.fn_repair_text(p_org, p_code), p_detail),
          jsonb_build_object('repair', p_code, 'before', p_before, 'after', p_after));
  -- A repair is not activity of the customer: the deal does not look touched today.
  update public.crm_leads set last_activity_at = v_last where id = p_lead and organization_id = p_org;
end $f$;
revoke execute on function public.fn_repair_trace(uuid, uuid, text, uuid, text, jsonb, jsonb, text) from public, anon, authenticated;

create or replace function public.fn_finalizar_comanda(
  p_org uuid,
  p_sale uuid,
  p_payment_method uuid,
  p_loyalty_points integer default 0
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  -- ⚠️ `record` e NÃO `public.sales%rowtype`, por D7 da ADR-0002: a tabela é do
  -- módulo e não existe onde ele não está instalado, e `%rowtype` é resolvido na
  -- CRIAÇÃO da função (medido em Postgres 15: `relation does not exist`).
  -- `record` não é um afrouxo: os campos são lidos por nome, e a função só roda
  -- onde a comanda existe — o guard logo abaixo recusa o resto.
  v_sale       record;
  v_conta      uuid;
  v_plano      uuid;
  v_total      bigint;
  v_item       record;
  v_entry      uuid;
begin
  if auth.uid() is null or not public.fn_role_at_least(p_org, 'agent') then
    raise exception 'comanda_forbidden' using errcode = '42501';
  end if;
  if to_regclass('public.sales') is null then
    raise exception 'modulo_nao_instalado' using errcode = 'P0001',
      hint = 'O módulo financeiro não está instalado nesta instalação.';
  end if;

  -- FOR UPDATE: duas finalizações simultâneas da mesma comanda geravam
  -- lançamento em dobro. O lock é o que torna esta função idempotente de fato,
  -- e não só na intenção.
  select * into v_sale from public.sales
   where id = p_sale and organization_id = p_org
   for update;

  if not found then
    raise exception 'comanda_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_sale.status = 'finalized' then
    -- Não é erro: quem chamou duas vezes recebe o mesmo desfecho.
    return jsonb_build_object('sale_id', v_sale.id, 'ja_finalizada', true);
  end if;
  if v_sale.status = 'cancelled' then
    raise exception 'comanda_cancelada' using errcode = '22023';
  end if;

  -- ─── #4845 — a comanda não fatura o atendimento de OUTRA empresa ───────────
  --
  -- A função é SECURITY DEFINER e conferia a empresa da COMANDA (`p_sale`), da
  -- forma de pagamento e da conta de destino — nunca a do `appointment_id` nem
  -- a do `contact_id` que a comanda carrega. Como ela grava `commissions` e um
  -- `financial_entries` PAGO na `p_org`, uma comanda da A apontando para um
  -- atendimento da B criava dinheiro na A por um serviço prestado na B.
  --
  -- Pior: o passo que marca o agendamento filtra `organization_id = p_org`,
  -- então o da B continuava `confirmed` e podia ser faturado outra vez lá. O
  -- índice único é por `(organization_id, appointment_id)`, logo nada impedia
  -- a cobrança dupla.
  --
  -- A guarda é do BANCO porque a função não tem um chamador só: `faturar-lote`
  -- e `comandas/[id]/finalizar` a chamam, e ela é EXECUTÁVEL por
  -- `authenticated` — pelo PostgREST, qualquer sessão com papel `agent` numa
  -- empresa alcança o RPC direto. Consertar apenas a rota deixaria a segunda
  -- porta aberta.
  --
  -- Roda ANTES de qualquer escrita (venda, comissões, lançamento, ponto,
  -- agendamento) e o erro não diz nada sobre a outra empresa: nem nome, nem
  -- valor, nem de quem é o id.
  if v_sale.appointment_id is not null and not exists (
    select 1 from public.calendar_appointments
     where id = v_sale.appointment_id and organization_id = p_org
  ) then
    raise exception 'agendamento_de_outra_organizacao' using errcode = '42501';
  end if;

  if v_sale.contact_id is not null and not exists (
    select 1 from public.contacts
     where id = v_sale.contact_id and organization_id = p_org
  ) then
    raise exception 'contato_de_outra_organizacao' using errcode = '42501';
  end if;

  select account_id into v_conta from public.payment_methods
   where id = p_payment_method and organization_id = p_org and is_active;
  if not found then
    raise exception 'forma_de_pagamento_invalida' using errcode = '22023';
  end if;
  if v_conta is null then
    -- A forma existe e não diz para onde o dinheiro vai. Recusar aqui é melhor
    -- que escolher uma conta por conta própria.
    raise exception 'forma_sem_conta'
      using errcode = '22023',
            hint = 'Esta forma de pagamento ainda não tem conta de destino. Defina em Configurações → Financeiro.';
  end if;

  select coalesce(sum(total_cents), 0) into v_total
    from public.sale_items where sale_id = p_sale and organization_id = p_org;
  v_total := greatest(v_total - coalesce(v_sale.discount_cents, 0), 0);

  -- (1) a venda
  update public.sales
     set status = 'finalized',
         finalized_at = now(),
         payment_method_id = p_payment_method,
         total_cents = v_total
   where id = p_sale;

  -- (2) a comissão por item, com o percentual CONGELADO na inclusão
  for v_item in
    select * from public.sale_items
     where sale_id = p_sale and organization_id = p_org and attendant_user_id is not null
  loop
    insert into public.commissions
      (organization_id, sale_item_id, attendant_user_id, percent, amount_cents)
    values (
      p_org, v_item.id, v_item.attendant_user_id, v_item.commission_percent,
      -- Sobre o item, NUNCA sobre o desconto da comanda: um desconto de caixa
      -- não pode reduzir o que quem atendeu combinou.
      floor(v_item.total_cents * v_item.commission_percent / 100.0)
    )
    on conflict (sale_item_id) do nothing;
  end loop;

  -- (3) a entrada na conta que a FORMA DE PAGAMENTO determina
  select id into v_plano from public.account_plans
   where organization_id = p_org and direction = 'in' and is_active
   order by created_at limit 1;

  -- #6240 — o caixa nasce no dia CIVIL da organização no instante do evento,
  -- a mesma régua da venda no relatório (#5904), e não no dia da sessão do
  -- Postgres (`default current_date`).
  -- A fully discounted sale moves no money: no cash entry. `entry_id` stays null.
  if v_total > 0 then
    insert into public.financial_entries
      (organization_id, account_id, account_plan_id, sale_id, direction, amount_cents,
       currency, description, entry_date, status, paid_at, origin, created_by_user_id)
    values (
      p_org, v_conta, v_plano, p_sale, 'in', v_total,
      v_sale.currency, format('Comanda #%s', v_sale.number),
      public.fn_dia_civil_da_organizacao(p_org, now()), 'paid', now(), 'sale', auth.uid()
    )
    returning id into v_entry;
  end if;

  -- (4) o ponto de fidelidade, idempotente pela chave da comanda
  if p_loyalty_points > 0 and v_sale.contact_id is not null then
    insert into public.loyalty_ledger
      (organization_id, contact_id, points, reason, sale_id, idempotency_key, created_by_user_id)
    values (
      p_org, v_sale.contact_id, p_loyalty_points, 'Comanda finalizada', p_sale,
      format('sale:%s', p_sale), auth.uid()
    )
    on conflict do nothing;
  end if;

  -- (5) o agendamento conclui — e SÓ se ainda estiver de pé.
  if v_sale.appointment_id is not null then
    update public.calendar_appointments
       set status = 'completed', outcome_recorded_at = now()
     where id = v_sale.appointment_id
       and organization_id = p_org
       -- A guarda que o sistema de origem não tinha em todos os caminhos:
       -- cancelado e faltou são desfechos DECIDIDOS, e faturar não os desfaz.
       and status not in ('cancelled', 'no_show');
  end if;

  return jsonb_build_object(
    'sale_id', v_sale.id,
    'number', v_sale.number,
    'total_cents', v_total,
    'entry_id', v_entry
  );
end $$;

revoke execute on function public.fn_finalizar_comanda(uuid, uuid, uuid, integer) from public, anon;
grant execute on function public.fn_finalizar_comanda(uuid, uuid, uuid, integer) to authenticated;

create or replace function public.fn_estornar_comanda(p_org uuid, p_sale uuid, p_motivo text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  -- ⚠️ `record` e NÃO `%rowtype`, por D7 da ADR-0002 (medido: `%rowtype` contra
  -- tabela do módulo ausente faz a CRIAÇÃO da função falhar).
  v_sale   record;
  v_orig   record;
  v_novo   uuid;
begin
  if auth.uid() is null or not public.fn_role_at_least(p_org, 'manager') then
    raise exception 'estorno_forbidden' using errcode = '42501';
  end if;
  if to_regclass('public.sales') is null then
    raise exception 'modulo_nao_instalado' using errcode = 'P0001',
      hint = 'O módulo financeiro não está instalado nesta instalação.';
  end if;

  select * into v_sale from public.sales
   where id = p_sale and organization_id = p_org for update;
  if not found then raise exception 'comanda_nao_encontrada' using errcode = 'P0002'; end if;
  if v_sale.status <> 'finalized' then
    raise exception 'comanda_nao_finalizada' using errcode = '22023';
  end if;
  if v_sale.reversed_at is not null then
    return jsonb_build_object('sale_id', v_sale.id, 'ja_estornada', true);
  end if;

  update public.sales set reversed_at = now(), reverse_reason = p_motivo where id = p_sale;

  -- O contra-lançamento de cada entrada da comanda. A original NÃO é tocada:
  -- ela está paga e é imutável (o trigger acima recusaria).
  for v_orig in
    select * from public.financial_entries
     where sale_id = p_sale and organization_id = p_org and origin = 'sale'
       -- An entry that already has its counter-entry is not reversed twice.
       and not exists (
         select 1 from public.financial_entries r where r.reverses_entry_id = financial_entries.id
       )
  loop
    -- #6240 — o contra-lançamento cai no dia CIVIL da organização no instante
    -- do estorno, a mesma régua da entrada original.
    insert into public.financial_entries
      (organization_id, account_id, account_plan_id, sale_id, direction, amount_cents,
       currency, description, entry_date, status, paid_at, origin, reverses_entry_id, created_by_user_id)
    values (
      p_org, v_orig.account_id, v_orig.account_plan_id, p_sale,
      case when v_orig.direction = 'in' then 'out' else 'in' end,
      v_orig.amount_cents, v_orig.currency,
      format('Estorno da comanda #%s', v_sale.number),
      public.fn_dia_civil_da_organizacao(p_org, now()), 'paid', now(), 'reversal',
      v_orig.id, auth.uid()
    )
    returning id into v_novo;
  end loop;

  -- A comissão vira 'reversed' — não some, porque ela existiu e alguém pode já
  -- ter sido pago por ela.
  update public.commissions c
     set status = 'reversed', reversed_at = now()
    from public.sale_items i
   where c.sale_item_id = i.id and i.sale_id = p_sale and c.status <> 'reversed';

  -- E o ponto de fidelidade volta como movimento NEGATIVO, nunca apagando o
  -- ganho: o livro-razão conta as duas coisas.
  insert into public.loyalty_ledger
    (organization_id, contact_id, points, reason, sale_id, idempotency_key, created_by_user_id)
  select p_org, v_sale.contact_id, -l.points, 'Estorno da comanda', p_sale,
         format('reversal:%s', p_sale), auth.uid()
    from public.loyalty_ledger l
   where l.sale_id = p_sale and l.organization_id = p_org and l.points > 0
     and v_sale.contact_id is not null
  on conflict do nothing;

  return jsonb_build_object('sale_id', v_sale.id, 'estornada', true);
end $$;

revoke execute on function public.fn_estornar_comanda(uuid, uuid, text) from public, anon;
grant execute on function public.fn_estornar_comanda(uuid, uuid, text) to authenticated;

-- Existing rows: a 'sale' entry of 1 cent on a sale whose total is zero never was money.
-- Paid entries are immutable and nothing is deleted, so it gets a counter-entry on the same day.
do $repair$
declare r record; v_rows integer := 0; v_new uuid;
begin
  if to_regclass('public.sales') is null or to_regclass('public.financial_entries') is null then
    return;
  end if;
  for r in
    select e.*, s.number as sale_number
      from public.financial_entries e
      join public.sales s on s.id = e.sale_id and s.organization_id = e.organization_id
     where e.origin = 'sale' and e.direction = 'in' and e.amount_cents = 1 and s.total_cents = 0
       and not exists (select 1 from public.financial_entries x where x.reverses_entry_id = e.id)
  loop
    insert into public.financial_entries
      (organization_id, account_id, account_plan_id, sale_id, direction, amount_cents,
       currency, description, entry_date, status, paid_at, origin, reverses_entry_id)
    values (r.organization_id, r.account_id, r.account_plan_id, r.sale_id, 'out', r.amount_cents,
       r.currency, format('%s #%s', public.fn_repair_text(r.organization_id, 'zero_sale_entry'), r.sale_number),
       r.entry_date, 'paid', now(), 'reversal', r.id)
    returning id into v_new;
    perform public.fn_repair_trace(r.organization_id, null, 'financial_entry', r.id, 'zero_sale_entry',
      jsonb_build_object('amount_cents', r.amount_cents, 'counter_entry', null),
      jsonb_build_object('amount_cents', r.amount_cents, 'counter_entry', v_new));
    v_rows := v_rows + 1;
  end loop;
  if v_rows > 0 then raise warning '9810: % one-cent entries counter-booked', v_rows; end if;
end
$repair$;
