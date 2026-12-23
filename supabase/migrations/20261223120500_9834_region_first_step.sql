-- manifest: **The first onboarding step sets time zone, currency and country together, in one locked write**, as often as the person returns to it, and never over a region chosen in Settings nor once the company keeps anything with a price. A region guessed at creation stays open. Existing companies are not touched. Idempotent, mirrored in the baseline appendix.
-- `region_undecided` tells who set the region: true = guessed at birth or written by the first
-- step (open), false = chosen, or older than the mark. Every write of the region ends it (trigger),
-- so the two functions below, which are not a choice, put it back.

-- A guess stays open; only a region the administrator typed (`region_chosen`) is a choice.
create or replace function public.fn_apply_new_organization_region(p_org uuid, p_region jsonb)
returns void language plpgsql set search_path = public, pg_temp as $$
declare
  v_timezone text := nullif(p_region->>'timezone', '');
  v_currency text := nullif(p_region->>'currency', '');
  v_country text := nullif(p_region->>'country', '');
begin
  if (v_timezone is not null and not exists (select 1 from pg_timezone_names where name = v_timezone))
    or v_currency not in ('AOA', 'BRL', 'EUR', 'MXN', 'PEN', 'USD')
    or v_country not in ('BR', 'PT', 'XX') then
    raise exception 'regiao_invalida' using errcode = '22023';
  end if;
  update public.organizations set
    timezone = coalesce(v_timezone, timezone),
    currency = coalesce(v_currency, currency),
    country = coalesce(v_country, country)
  where id = p_org and coalesce(v_timezone, v_currency, v_country) is not null;
  if (p_region->>'region_chosen') is distinct from 'true' then
    update public.organizations set region_undecided = true where id = p_org;
  end if;
end $$;
revoke all on function public.fn_apply_new_organization_region(uuid,jsonb) from public,anon,authenticated;

-- Does the company keep anything with a price or a currency? Reads the catalog, so a new table
-- counts by itself; the exceptions are what the installation spends or charges, not its prices.
create or replace function public.fn_organization_has_prices(p_org uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_table record;
  v_found boolean;
begin
  for v_table in
    select c.oid::regclass as name, string_agg(quote_ident(a.attname), ',') as columns
      from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
       and a.attname ~ '(^|_)(cents|currency|moeda)$'
       and exists (select 1 from pg_attribute o
         where o.attrelid = c.oid and o.attname = 'organization_id' and not o.attisdropped)
       and c.relname not in ('agent_turn_traces', 'ai_agent_runs', 'ai_agent_versions', 'ai_budgets',
         'ai_invocations', 'cobranca_assinaturas', 'jev_router_decisions', 'llm_calls')
     group by c.oid
  loop
    execute format('select exists (select 1 from %s where organization_id = $1 and num_nonnulls(%s) > 0)',
      v_table.name, v_table.columns) into v_found using p_org;
    if v_found then return true; end if;
  end loop;
  -- Amounts kept without a column of their own.
  return exists (select 1 from public.crm_metas where organization_id = p_org and indicador = 'valor_vendido')
    or exists (select 1 from public.promise_table_versions where organization_id = p_org and values ? 'minPriceCents')
    or exists (select 1
         from public.crm_pipelines p
         cross join lateral jsonb_array_elements(
           case when jsonb_typeof(p.settings->'fields') = 'array' then p.settings->'fields' else '[]'::jsonb end) f
         join public.contacts c on c.organization_id = p_org and c.custom_fields ? (f->>'key')
        where p.organization_id = p_org and f->>'type' = 'currency');
end $$;
revoke all on function public.fn_organization_has_prices(uuid) from public,anon,authenticated;

-- The first onboarding step. Answers the zone the company is left with: another one than the one
-- asked means the region was kept as it was; null, that the company already finished the wizard.
-- FOR UPDATE waits for a choice in Settings and for any row being inserted for this company.
create or replace function public.fn_set_region_from_first_step(
  p_org uuid, p_timezone text, p_currency text default null, p_country text default null
) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_org public.organizations%rowtype;
begin
  select * into v_org from public.organizations where id = p_org and onboarded_at is null for update;
  if not found then return null; end if;
  if not v_org.region_undecided or public.fn_organization_has_prices(p_org) then
    return v_org.timezone;
  end if;
  -- No currency = the zone names no place (UTC): there is no country to follow.
  update public.organizations set
    timezone = p_timezone,
    currency = coalesce(p_currency, currency),
    country = case when p_currency is null then country else p_country end
  where id = p_org;
  update public.organizations set region_undecided = true where id = p_org;
  return p_timezone;
end $$;
revoke all on function public.fn_set_region_from_first_step(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.fn_set_region_from_first_step(uuid,text,text,text) to service_role;
