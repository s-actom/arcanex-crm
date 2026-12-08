-- manifest: **Transaction-local keys move to the `arcanex.*` namespace in live databases.** `cliente_pela_agenda`, `desfecho_pelo_negocio` and `meta_capi_birth_lead_id` are set and read inside the same transaction by our own functions; the baseline already uses `arcanex.*`. Databases built from the migration chain (or a partial baseline re-apply) still carry the old namespace in some bodies. This rewrites those bodies in one statement. Idempotent: a database without the old keys is untouched; same block appended to `baseline.sql`.

-- Rewrites, in place, every live public function that still reads or writes the
-- transaction-local keys under the old namespace. pg_get_functiondef keeps the
-- current body (whatever later migration defined it), security definer,
-- search_path, owner and grants; only the key namespace changes. Setter and
-- reader move together in this one statement, so no window has them disagree.
do $f$
declare
  r record;
begin
  for r in
    select p.oid
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prokind = 'f'
       and p.prosrc ~ 'deskcomm\.(cliente_pela_agenda|desfecho_pelo_negocio|meta_capi_birth_lead_id)'
  loop
    execute regexp_replace(
      pg_catalog.pg_get_functiondef(r.oid),
      'deskcomm\.(cliente_pela_agenda|desfecho_pelo_negocio|meta_capi_birth_lead_id)',
      'arcanex.\1',
      'g');
  end loop;
end
$f$;
