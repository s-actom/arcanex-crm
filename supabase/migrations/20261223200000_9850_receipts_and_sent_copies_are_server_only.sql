-- 9850 - stored responses and sent copies are read and written only by the server
-- manifest: **A member could read message text of contacts hidden from them, in two internal tables.** The stored responses of repeated requests and the copies of what the automation sent are now read and written only by the server. Screens do not change. While updating, a request repeated with the same key in the seconds before the new version is up can create twice.

-- Stored responses of creation routes (idempotency_keys) and the text of what the engine sent (outbound_copies)
-- carry contact data, and any member of the company read and changed them. Both become server-only: no policy and
-- no privilege for a session or for anon. The server writes them with the service key or the direct connection.
do $$
declare p record;
begin
  for p in select policyname, tablename from pg_policies
            where schemaname = 'public' and tablename in ('idempotency_keys', 'outbound_copies')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;
revoke all on public.idempotency_keys, public.outbound_copies from public, anon, authenticated;
grant all on public.idempotency_keys, public.outbound_copies to service_role;
