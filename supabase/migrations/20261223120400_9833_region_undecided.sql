-- manifest: **New companies are marked as having an undecided region** until someone writes time zone, currency or country, so the first onboarding step may fill them from the browser. Companies that existed before the update are never marked. Idempotent, mirrored in the baseline appendix.
-- Existing companies get `false`: they are never touched. Only rows inserted from now on start
-- undecided, and the first write of the region, even with the same value, ends it.
alter table public.organizations add column if not exists region_undecided boolean not null default false;
alter table public.organizations alter column region_undecided set default true;

create or replace function public.fn_organization_region_chosen()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  new.region_undecided := false;
  return new;
end $$;
revoke all on function public.fn_organization_region_chosen() from public,anon,authenticated;
drop trigger if exists trg_organization_region_chosen on public.organizations;
create trigger trg_organization_region_chosen before update of timezone, currency, country
  on public.organizations for each row execute function public.fn_organization_region_chosen();
