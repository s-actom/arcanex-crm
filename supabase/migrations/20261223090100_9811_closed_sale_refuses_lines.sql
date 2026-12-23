-- manifest: A sale that is being checked out, finalized or cancelled refuses new and removed lines, also when the request raced the checkout.

-- The lock is the point: `for share` waits for a checkout in flight and then reads the
-- committed status. Only API roles are guarded, so migrations, restores and fixtures run as before.
create or replace function public.fn_guard_closed_sale_items()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_row record;
  v_status text;
begin
  if tg_op = 'DELETE' then v_row := old; else v_row := new; end if;
  if coalesce(current_setting('role', true), 'none') not in ('authenticated', 'service_role') then
    return v_row;
  end if;
  -- Removing a whole organization cascades here while its sales may still exist.
  if tg_op = 'DELETE'
     and not exists (select 1 from public.organizations where id = v_row.organization_id) then
    return v_row;
  end if;
  select status into v_status from public.sales
   where id = v_row.sale_id and organization_id = v_row.organization_id
   for share;
  if found and v_status <> 'open' then
    raise exception 'sale_not_open' using errcode = 'P0001';
  end if;
  return v_row;
end $f$;
revoke execute on function public.fn_guard_closed_sale_items() from public, anon, authenticated;

create or replace function public.fn_financeiro_ligar_caixa_a_comanda()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  -- A closed sale takes no new or removed lines (migration 9811). Installed here because the
  -- provisioner calls this routine, so a module installed later gets the guard too. The guard
  -- function is created by a later block on the first pass of the baseline.
  if to_regclass('public.sale_items') is not null
     and to_regprocedure('public.fn_guard_closed_sale_items()') is not null then
    drop trigger if exists trg_guard_closed_sale_items on public.sale_items;
    create trigger trg_guard_closed_sale_items
      before insert or delete or update of sale_id, quantity, unit_price_cents, discount_cents, total_cents
      on public.sale_items
      for each row execute function public.fn_guard_closed_sale_items();
  end if;

  if to_regclass('public.financial_entries') is null
     or to_regclass('public.sales') is null then
    return;
  end if;
  if exists (
    select 1
      from pg_constraint c
      join pg_attribute a
        on a.attrelid = c.conrelid
       and a.attnum = any (c.conkey)
     where c.contype = 'f'
       and c.conrelid = 'public.financial_entries'::regclass
       and c.confrelid = 'public.sales'::regclass
       and a.attname = 'sale_id'
  ) then
    return;
  end if;
  -- `drop constraint if exists` + `add` é a forma canônica do apêndice
  -- (`tests/unit/baseline-reaplicavel.test.ts:102`): o Postgres não tem
  -- `add constraint if not exists`, e sem o drop o update.sh do clone erra
  -- `already exists` quando o nome já nasceu de uma passada anterior. Aqui o
  -- drop só executa quando NENHUMA FK da relação existe (a guarda acima), então
  -- ele não desfaz `financial_entries_sale_id_fkey` da main.
  alter table public.financial_entries
    drop constraint if exists financeiro_sale_id_fkey,
    add constraint financeiro_sale_id_fkey
    foreign key (sale_id) references public.sales(id) on delete set null;
end $f$;

revoke execute on function public.fn_financeiro_ligar_caixa_a_comanda() from public, anon, authenticated;
grant execute on function public.fn_financeiro_ligar_caixa_a_comanda() to service_role;

select public.fn_financeiro_ligar_caixa_a_comanda();
