-- manifest: **Unlinking a person from a company needs `manager` again.** The `company_people_delete` policy goes from `agent` (9740) back to `manager`, matching the route; creating the link stays at `agent`. Idempotent; same block appended to `baseline.sql`.

-- Unlinking a person from a company goes back to `manager` in the database, the same floor as
-- `DELETE /api/v1/company-people/:id`. Migration 9740 had lowered it to `agent`; creating the link
-- stays at `agent` (9370). Only the policy changes: no row is touched.
drop policy if exists company_people_delete on public.company_people;
create policy company_people_delete on public.company_people
  for delete using (organization_id in (select public.fn_user_org_ids())
                    and public.fn_role_at_least(organization_id, 'manager'));
