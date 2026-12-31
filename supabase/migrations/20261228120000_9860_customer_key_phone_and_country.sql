-- manifest: in a conversation the customer column of an external database holds a phone, with an optional country for numbers written without the calling code; only the server writes the connections.
-- 9860: the customer key is a phone, and its country can be declared.
-- Also: the session loses its write on `external_db_connections` (the routes, which write with the
-- service role, hold the public-mark rule and the audit), and the last inbound message and the
-- proven-sender marks of a message get their indexes.
-- An e-mail column stops being the customer column (phone is the only identity a channel proves), before the rule.
alter table public.external_db_connections
  add column if not exists customer_key_country text;
-- The session reads these tables column by column (migration 9794).
grant select (customer_key_country) on public.external_db_connections to authenticated;

update public.external_db_connections
   set customer_key_column = null, customer_key_kind = null
 where customer_key_kind = 'email';

alter table public.external_db_connections
  drop constraint if exists external_db_connections_customer_key_kind_conhecido;
alter table public.external_db_connections
  add constraint external_db_connections_customer_key_kind_conhecido
    check (customer_key_kind is null or customer_key_kind = any (array['phone'::text]));

alter table public.external_db_connections
  drop constraint if exists external_db_connections_customer_key_country_format;
alter table public.external_db_connections
  add constraint external_db_connections_customer_key_country_format
    check (customer_key_country is null or customer_key_country ~ '^[A-Z]{2}$');

comment on column public.external_db_connections.customer_key_column is
  'Column of the external tables that holds the customer phone. In a conversation the agent query is filtered by it with the proven number. NULL = not set: only what is public is read.';
comment on column public.external_db_connections.customer_key_kind is
  'What customer_key_column holds: phone. Set together with customer_key_column.';

comment on column public.external_db_connections.customer_key_country is
  'ISO-2 country of the numbers in customer_key_column. NULL = not declared: numbers without the calling code are not compared.';

drop view if exists public.external_db_connections_safe;
create view public.external_db_connections_safe
  with (security_invoker = true)
  as
  select id, organization_id, label, host, port, database_name, username,
         ssl_mode, enabled, max_rows, max_filters, max_response_bytes,
         customer_key_column, customer_key_kind,
         last_tested_at, last_test_ok, last_test_error,
         created_by, created_at, updated_at,
         source_mode, jsonb_array_length(sources) as sources_count,
         db_type, last_test_aviso,
         jsonb_array_length(receitas) as receitas_count,
         customer_key_country
  from public.external_db_connections;

revoke all on public.external_db_connections_safe from anon, authenticated, service_role;
grant select on public.external_db_connections_safe to authenticated, service_role;

-- Only the server writes this table. The support locks and the role floor follow the privilege.
revoke insert, update, delete on public.external_db_connections from authenticated;
drop policy if exists papel_minimo_delete on public.external_db_connections;
drop policy if exists papel_minimo_insert on public.external_db_connections;
drop policy if exists papel_minimo_update on public.external_db_connections;
do $travas$ begin perform public.fn_aplicar_travas_de_suporte(); end $travas$;

-- The proven sender is read from the last inbound message of a conversation.
create index if not exists idx_messages_ultima_recebida
  on public.messages (organization_id, conversation_id, created_at desc, id desc)
  where direction = 'inbound';

-- Whether a number and a LID were ever seen tied differently, read in both directions.
create index if not exists idx_messages_lid_comprovado
  on public.messages (organization_id, (metadata->>'remetente_lid_comprovado'), (metadata->>'remetente_comprovado'))
  where (metadata->>'remetente_lid_comprovado') is not null;
create index if not exists idx_messages_numero_com_lid_comprovado
  on public.messages (organization_id, (metadata->>'remetente_comprovado'), (metadata->>'remetente_lid_comprovado'))
  where (metadata->>'remetente_lid_comprovado') is not null;

notify pgrst, 'reload schema';
