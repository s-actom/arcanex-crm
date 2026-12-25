-- manifest: **Nobody links new data to a contact hidden from them.** With each seller seeing only their own contacts, a colleague's contact could still receive a call, a proposal, a phone or a note by naming its id, and an own task or appointment could be pointed at it afterwards. Reading was already closed; nothing changes for managers nor for companies without that option.
-- 9856 - nothing new on a hidden contact
-- Creating is refused on every record that points at a hidden contact, not only on the four that give a hold on it.
-- The history of the deal stays out: it records what the person has just done, a deal they handed over included.
-- 9856: the conversations the caller was invited to. The invitation shows the conversation, never the contact's record.
create or replace function private.fn_conversas_acompanhadas()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select p.conversation_id from public.conversation_participants p where p.user_id = (select auth.uid()) and p.left_at is null
$$;
revoke all on function private.fn_conversas_acompanhadas() from public, anon;
grant execute on function private.fn_conversas_acompanhadas() to authenticated, service_role;

create or replace function private.fn_conversas_escondidas()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select c.id from public.conversations c
   where c.organization_id in (select s.organization_id from public.fn_contact_scope() s where not s.org_wide_read)
     and c.contact_id in (select e from private.fn_contactos_escondidos() e)
     and c.id not in (select a from private.fn_conversas_acompanhadas() a)
$$;

create or replace function private.fn_regra_do_contacto(p_tabela text)
returns text language sql stable set search_path = '' as $$
  select case p_tabela
           when 'conversations' then 'id in (select a from private.fn_conversas_acompanhadas() a) or ' || r
           when 'messages' then 'conversation_id in (select a from private.fn_conversas_acompanhadas() a) or ' || r
           when 'crm_tasks' then 'assigned_to = (select auth.uid()) or ' || r
           when 'calendar_appointments' then
             'owner_user_id = (select auth.uid()) or id in (select m from private.fn_compromissos_meus() m) or ' || r
           else r end
    from private.fn_ligacoes_do_contacto(p_tabela) r
$$;

create or replace function public.fn_aplicar_contacto_escondido() returns void
language plpgsql set search_path = public as $$
declare t record; v_cmd text; v_regra text; v_read text;
begin
  if current_setting('arcanex.adiar_regra_do_contacto', true) = 'on' then return; end if;
  for t in
    select d.tabela
      from (select distinct p.tabela from private.fn_pendentes_do_contacto() p) d
      join pg_class c on c.relname = d.tabela and c.relnamespace = 'public'::regnamespace and c.relrowsecurity
     where has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'insert')
        or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete')
  loop
    -- 9852: one rule for reading, changing and deleting; working it out is what costs.
    v_read := private.fn_regra_do_contacto(t.tabela);
    foreach v_cmd in array array['select', 'insert', 'update', 'delete'] loop
      v_regra := null;
      if (v_cmd = 'select' or exists (
            select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.tabela and p.permissive = 'PERMISSIVE'
               and p.cmd in (upper(v_cmd), 'ALL') and p.roles && array['public', 'authenticated']::name[]))
         and (v_cmd <> 'insert' or t.tabela <> 'crm_lead_activities') then
        -- Answering in a conversation one was invited to is not a new link: a message always repeats the contact of its own.
        v_regra := case when v_cmd = 'insert' and t.tabela <> 'messages' then private.fn_ligacoes_do_contacto(t.tabela) else v_read end;
        -- A wanted rule that comes out empty would drop the policy without a word.
        if v_regra is null then raise exception 'contacto_escondido: empty rule for % (%)', t.tabela, v_cmd; end if;
      end if;
      perform private.fn_repor_politica(t.tabela, 'contacto_escondido_' || v_cmd, v_cmd,
        case when v_cmd <> 'insert' then v_regra end, case when v_cmd = 'insert' then v_regra end);
    end loop;
  end loop;
end $$;
revoke execute on function public.fn_aplicar_contacto_escondido() from public, anon, authenticated, service_role;

-- Whoever holds a task or an appointment keeps it, whatever its contact, so the rule for changing cannot tell a
-- link that was already there from a new one. This asks only about the link that changes.
-- Runs as its owner because a session cannot enter the private schema; who is asking still comes from the token.
create or replace function public.fn_ligacao_a_contacto_escondido() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_novo jsonb := to_jsonb(new); v_antigo jsonb := to_jsonb(old);
begin
  if not exists (select 1 from private.fn_orgs_restritas()) then return new; end if;
  if (v_novo ->> 'contact_id' is distinct from v_antigo ->> 'contact_id'
      and (v_novo ->> 'contact_id')::uuid in (select e from private.fn_contactos_escondidos() e))
     or (v_novo ->> 'lead_id' is distinct from v_antigo ->> 'lead_id'
      and (v_novo ->> 'lead_id')::uuid in (select e from private.fn_negocios_escondidos() e))
     or (v_novo ->> 'conversation_id' is distinct from v_antigo ->> 'conversation_id'
      and (v_novo ->> 'conversation_id')::uuid in (select e from private.fn_conversas_escondidas() e)) then
    raise exception 'contacto_escondido' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.fn_ligacao_a_contacto_escondido() from public, anon, authenticated, service_role;

create or replace trigger trg_ligacao_a_contacto_escondido before update on public.crm_tasks
  for each row when (current_user in ('authenticated', 'anon')
    and (old.contact_id is distinct from new.contact_id or old.lead_id is distinct from new.lead_id))
  execute function public.fn_ligacao_a_contacto_escondido();

create or replace trigger trg_ligacao_a_contacto_escondido before update on public.calendar_appointments
  for each row when (current_user in ('authenticated', 'anon')
    and (old.contact_id is distinct from new.contact_id or old.conversation_id is distinct from new.conversation_id))
  execute function public.fn_ligacao_a_contacto_escondido();

-- The three ways the calendar creates an appointment for a session run as their owner, where the rule for creating
-- does not reach. The token still says who is asking; the server's own work carries nobody.
create or replace trigger trg_ligacao_nova_a_contacto_escondido before insert on public.calendar_appointments
  for each row when (current_user not in ('authenticated', 'anon') and auth.uid() is not null
    and (new.contact_id is not null or new.conversation_id is not null))
  execute function public.fn_ligacao_a_contacto_escondido();

-- An UPDATE or DELETE that names no row reads none, so the rule for reading the contacts does not reach it. What is
-- written is left open: handing a contact over to a colleague hides it from who hands it over.
select private.fn_repor_politica('contacts', 'contacto_escondido_' || v.verbo, v.verbo,
    '(select not exists (select 1 from private.fn_orgs_restritas())) or id not in (select e from private.fn_contactos_escondidos() e)', v.escrita)
  from (values ('update', 'true'), ('delete', null)) v(verbo, escrita);

-- Settling a bill writes the commission, the cash entry and the points as its owner: the rule is asked here.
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

  -- A sale hidden from this seller answers as if it were not there (9856).
  if not found or p_sale in (select e from private.fn_ids_escondidos('sales') e) then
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

select public.fn_aplicar_contacto_escondido();

notify pgrst, 'reload schema';
