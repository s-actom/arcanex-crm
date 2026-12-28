-- manifest: the AI finds the external data sources in installs whose database account is not `postgres`.
-- 9857: the server reads the list of external connections by explicit grants, the same in every install.
-- The view is made again by whoever applies the schema, and only an install whose account is `postgres` gives the server
-- its reading by default (and both roles a right to write that nobody uses). In any other, the AI found no external data
-- source, and nothing said why. Now every install has the same: reading, and nothing else.
revoke all on public.external_db_connections_safe from authenticated, service_role;
grant select on public.external_db_connections_safe to authenticated, service_role;

notify pgrst, 'reload schema';
