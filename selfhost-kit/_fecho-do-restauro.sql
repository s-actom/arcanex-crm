-- arcanex-fecho: 1
-- Closes the door before anything is loaded: without USAGE on `public` nobody
-- reaches a table or a function, whatever its own privileges say. The default
-- privileges of the destination project are cleared so that only the lines at
-- the end of the backup file decide who gets what. Safe to run twice.
do $fecho$
declare p text;
begin
  revoke usage on schema public from public;
  foreach p in array array['anon','authenticated','service_role'] loop
    if to_regrole(p) is not null then
      execute format('revoke usage on schema public from %I', p);
      execute format('alter default privileges in schema public revoke all on tables from %I', p);
      execute format('alter default privileges in schema public revoke all on sequences from %I', p);
      execute format('alter default privileges in schema public revoke all on functions from %I', p);
    end if;
  end loop;
end $fecho$;
