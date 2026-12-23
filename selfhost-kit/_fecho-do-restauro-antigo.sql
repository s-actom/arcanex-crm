-- For a backup WITHOUT the `arcanex-fecho` mark (taken by an older kit). Run it
-- before loading. Such a dump carries no GRANT at all: what authenticated and
-- service_role can do comes from the destination's default privileges, and the
-- baseline only restores part of it. So the door (USAGE) and the anonymous role
-- are closed here, and the rest is written out instead of trusting the project
-- (new Supabase projects may no longer grant anything automatically).
-- The baseline, reapplied after the load, opens the door again.
do $fecho$ begin
  revoke usage on schema public from public, anon, authenticated;
  alter default privileges revoke execute on functions from public;
  alter default privileges in schema public revoke all on tables from anon;
  alter default privileges in schema public revoke all on sequences from anon;
  alter default privileges in schema public revoke all on functions from anon;
  alter default privileges in schema public grant all on tables to authenticated, service_role;
  alter default privileges in schema public grant all on sequences to authenticated, service_role;
  alter default privileges in schema public grant all on functions to authenticated, service_role;
end $fecho$;
