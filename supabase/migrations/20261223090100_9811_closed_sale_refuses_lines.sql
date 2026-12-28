-- manifest: A sale that is being checked out, finalized or cancelled refuses new and removed lines, also when the request raced the checkout.

-- The lock is the point: `for share` waits for a checkout in flight and then reads the
-- committed status. Only API roles are guarded, so migrations, restores and fixtures run as before.
create or replace function public.fn_guard_closed_sale_items()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_api boolean := coalesce(current_setting('role', true), 'none') in ('authenticated', 'service_role');
  v_sale uuid;
  v_org uuid;
  v_status text;
begin
  -- A line and its sale belong to the same company, whoever writes.
  if tg_op <> 'DELETE' then
    select organization_id into v_org from public.sales where id = new.sale_id;
    if found and v_org <> new.organization_id then
      raise exception 'sale_of_other_organization' using errcode = '42501';
    end if;
  end if;
  if v_api then
    -- Removing a whole organization cascades here while its sales may still exist.
    if tg_op = 'DELETE'
       and not exists (select 1 from public.organizations where id = old.organization_id) then
      return old;
    end if;
    -- The sale the line leaves and the sale it lands on are both checked.
    for v_sale in
      select distinct x from unnest(array[
        case when tg_op <> 'INSERT' then old.sale_id end,
        case when tg_op <> 'DELETE' then new.sale_id end]) as x
       where x is not null order by x
    loop
      select status into v_status from public.sales where id = v_sale for share;
      if found and v_status <> 'open' then
        raise exception 'sale_not_open' using errcode = 'P0001';
      end if;
    end loop;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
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
      before insert or delete or update of organization_id, sale_id, quantity, unit_price_cents, discount_cents, total_cents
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

-- Lines already written on the sale of another company. In a sale still open the line is removed,
-- with the whole row kept in the audit log; a closed sale is history and is only counted.
do $repair$
declare r record; v_removed integer := 0; v_kept integer := 0;
begin
  if to_regclass('public.sale_items') is null or to_regclass('public.sales') is null then return; end if;
  for r in
    select i.id, i.organization_id, s.status, to_jsonb(i) as row_data
      from public.sale_items i join public.sales s on s.id = i.sale_id
     where s.organization_id <> i.organization_id
  loop
    if r.status = 'open' then
      delete from public.sale_items where id = r.id;
      perform public.fn_repair_trace(r.organization_id, null, 'sale_item', r.id, 'foreign_line', r.row_data, null);
      v_removed := v_removed + 1;
    else
      v_kept := v_kept + 1;
    end if;
  end loop;
  if v_removed + v_kept > 0 then
    raise warning '9811: % lines of another company removed from open sales, % left in closed sales', v_removed, v_kept;
  end if;
end
$repair$;
