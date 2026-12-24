-- manifest: **Erasing a person (anonymise or delete) reaches every record that points at them.** Records linked to the person by a column are emptied in the erasing transaction; records that only cite one of their ids are emptied in batches by the worker. Nothing is searched by name; amounts, dates and ids stay.
-- Erasing a person (anonymise or delete) reaches every record that points at them.
--
-- A row is touched only when an IDENTIFIER links it to the person: a link column,
-- or the id of the record, deal or conversation inside it. Phone and e-mail match
-- only a whole normalised field of a row linked to nobody else; the name never
-- searches anything. The column-by-column decision is in
-- tests/invariants/lgpd-inventario-de-colunas.
--
-- Kept on purpose: amounts, currencies, dates, statuses, ids.

-- Keeps only what a replay needs: ids, timestamps, numbers and enum-like keys.
create or replace function public.fn_lgpd_so_referencias(p jsonb, p_chave text default '')
returns jsonb language sql immutable set search_path = public, pg_temp as $$
  select case jsonb_typeof(p)
    when 'object' then coalesce((
      select jsonb_object_agg(e.key, public.fn_lgpd_so_referencias(e.value, e.key))
        from jsonb_each(p) e), '{}'::jsonb)
    when 'array' then coalesce((
      select jsonb_agg(public.fn_lgpd_so_referencias(e.value, p_chave))
        from jsonb_array_elements(p) e), '[]'::jsonb)
    when 'string' then case
      when p #>> '{}' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p
      when p #>> '{}' ~ '^\d{4}-\d{2}-\d{2}([T ][0-9:.+Z-]*)?$' then p
      when p_chave in ('status','type','direction','kind','channel','action','provider','event_type',
                       'currency','outcome','reason_code','from_status','to_status','step','tool_name',
                       'decision','source_module') then p
      else 'null'::jsonb end
    when 'number' then case
      when p_chave ~* 'phone|telefone|cpf|cnpj|document|whatsapp' then 'null'::jsonb
      else p end
    else p
  end
$$;
revoke all on function public.fn_lgpd_so_referencias(jsonb, text) from public, anon, authenticated, service_role;

-- Does this text cite the person? `p_agulhas` are lower-case ids, phone digits, e-mail and name. Erasing one person
-- never touches another, nor the rest of their own record:
--   uuid: anywhere (it cannot be inside anything else);
--   phone: digits only, however punctuated, with or without the country code, as `fn_lgpd_corpo_cita` reads numbers;
--   e-mail: the whole address (`ana@` is not in `mariana@`, and the domain does not go on after it);
--   name: a single word only when the whole field is it; a full name also as whole words inside a text.
-- `position` goes first: patterns only run on text that already holds part of the needle.
create or replace function public.fn_lgpd_cita(p_texto text, p_agulhas text[])
returns boolean language sql immutable set search_path = public, pg_temp as $$
  select p_texto is not null and exists (
    select 1 from unnest(p_agulhas) a
     where case
       when a ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then position(a in lower(p_texto)) > 0
       when a ~ '^\d+$' then position(right(a, 2) in p_texto) > 0 and (
         select public.fn_lgpd_corpo_cita(p_texto, jsonb_build_object(a, true, '00' || a, true),
                  case when length(n) >= 8 then jsonb_build_object(n, true, '0' || n, true) else '{}'::jsonb end,
                  '{}'::jsonb, '{}'::text[])
             -- Without the country code and after another number ("apto 12 (31) 9…"), which joins them above.
             or coalesce(length(n) >= 8 and p_texto ~
                  ('(^|[^0-9+])(?<!(^|[^0-9])(\+|00)[0-9]{1,3}[ ().-]{1,3})' || regexp_replace(n, '(\d)', '\1[ ().-]{0,3}', 'g') || '($|[^0-9])'), false)
           from (select substring(a from
             '^(?:351|244|258|238|591|593|595|598|55|34|39|44|52|57|54|56|51|58|90|86|33|49|1)(\d+)$') as n) x)
       when a ~ '@' then position(a in lower(p_texto)) > 0 and lower(p_texto) ~
         ('(^|[^[:alnum:]._%+''-]|\\[nrt])[''_-]*' || regexp_replace(a, '([^[:alnum:]])', '\\\1', 'g')
          || '($|[^[:alnum:]_.-]|[._-]($|[^[:alnum:]]))')
       -- One word is also a fruit, a street or part of another word; two or more name the person.
       when btrim(a) !~ '\s' then btrim(lower(p_texto), E' \t\r\n') = a
       else position(a in lower(p_texto)) > 0 and lower(p_texto) ~
         ('(^|[^[:alnum:]]|\\[nrt])' || regexp_replace(a, '([^[:alnum:]])', '\\\1', 'g') || '($|[^[:alnum:]])')
     end)
$$;
revoke all on function public.fn_lgpd_cita(text, text[]) from public, anon, authenticated, service_role;

-- Drops only the strings that cite the person; the rest of the document stays.
create or replace function public.fn_lgpd_sem_identificadores(p jsonb, p_agulhas text[])
returns jsonb language sql immutable set search_path = public, pg_temp as $$
  select case
    -- Cheap superset of what `fn_lgpd_cita` can match (the needle as JSON writes it; the last 8 digits of a number
    -- with all punctuation gone). A document that cannot cite the person is left as it is, at any depth.
    when not exists (
      select 1 from (select lower(p::text) as texto, regexp_replace(p::text, '\D', '', 'g') as digitos offset 0) d,
             unnest(p_agulhas) a
       where case when a ~ '^\d+$' then position(right(a, 8) in d.digitos) > 0
                  else position(substr(to_jsonb(a)::text, 2, length(to_jsonb(a)::text) - 2) in d.texto) > 0 end) then p
    when jsonb_typeof(p) = 'object' then coalesce((
      select jsonb_object_agg(e.key, public.fn_lgpd_sem_identificadores(e.value, p_agulhas))
        from jsonb_each(p) e
       -- An e-mail or a number used as the key goes with its entry; a name is never looked for in keys.
       where not (e.key ~ '[@0-9]'
              and public.fn_lgpd_cita(e.key, array(select a from unnest(p_agulhas) a where a ~ '@' or a ~ '^\d{8,}$')))),
      '{}'::jsonb)
    when jsonb_typeof(p) = 'array' then coalesce((
      select jsonb_agg(public.fn_lgpd_sem_identificadores(e.value, p_agulhas))
        from jsonb_array_elements(p) e), '[]'::jsonb)
    when jsonb_typeof(p) = 'string' then case when public.fn_lgpd_cita(p #>> '{}', p_agulhas) then 'null'::jsonb else p end
    -- A short number (a price, a quantity) is never a phone.
    when jsonb_typeof(p) = 'number' and length(regexp_replace(p #>> '{}', '\D', '', 'g')) >= 8
      then case when public.fn_lgpd_cita(p #>> '{}', p_agulhas) then 'null'::jsonb else p end
    else p
  end
$$;
revoke all on function public.fn_lgpd_sem_identificadores(jsonb, text[]) from public, anon, authenticated, service_role;

-- Work that is too slow for the transaction that erases: everything found by an id
-- cited inside JSON or free text. One row is ONE piece of work and knows whose it is;
-- it goes only when the rows, the files and whoever was still writing are done.
create table if not exists public.lgpd_apagamentos_pendentes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  -- The record, when the work is about one. Several records deleted at once share an item.
  contact_id uuid,
  -- The records this work belongs to, and those they were merged into: what a request looks up.
  titulares uuid[] not null default '{}',
  ids uuid[] not null default '{}',
  -- Name, phones and e-mail, only while an anonymised record is not finished.
  fichas jsonb not null default '[]',
  limpar_auditoria boolean not null default false,
  antigo boolean not null default false,
  status text not null default 'pendente' check (status in ('pendente','falhado')),
  attempts int not null default 0,
  last_error text,
  next_attempt_at timestamptz not null default now(),
  -- Where the batched half resumes: 1 to 9 the tables, 10 the closing, 11 only files left.
  etapa int not null default 1,
  cursor_id uuid,
  -- Transactions from this one on may have written behind the cursor.
  volta_desde xid8,
  -- When the erasing transaction committed.
  apagado_em timestamptz,
  -- An AI turn was running at the erasure: give it time to end, never longer than this.
  esperar_ate timestamptz,
  canais uuid[] not null default '{}',
  -- Set by a direct redaction: the records must be gone at COMMIT.
  exige_exclusao boolean not null default false,
  created_at timestamptz not null default now(),
  -- The last deletion that joined this item: writes still open at it are waited for too.
  juntado_em timestamptz not null default now()
);
create index if not exists lgpd_apagamentos_pendentes_prontos_idx
  on public.lgpd_apagamentos_pendentes (next_attempt_at) where status = 'pendente';
-- One item per person: a second erasure revives it, given up or not.
create unique index if not exists lgpd_apagamentos_pendentes_ficha_uk
  on public.lgpd_apagamentos_pendentes (organization_id, contact_id) where contact_id is not null;
alter table public.lgpd_apagamentos_pendentes enable row level security;
revoke all on public.lgpd_apagamentos_pendentes from anon, authenticated;
grant select, insert, update, delete on public.lgpd_apagamentos_pendentes to service_role;

-- The files an item still has to see gone.
create table if not exists public.lgpd_ficheiros_do_apagamento (
  item_id uuid not null references public.lgpd_apagamentos_pendentes(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  bucket text not null,
  object_path text not null,
  primary key (item_id, bucket, object_path)
);
create index if not exists lgpd_ficheiros_do_apagamento_org_idx
  on public.lgpd_ficheiros_do_apagamento (organization_id);
alter table public.lgpd_ficheiros_do_apagamento enable row level security;
revoke all on public.lgpd_ficheiros_do_apagamento from anon, authenticated;
grant select, insert, update, delete on public.lgpd_ficheiros_do_apagamento to service_role;

-- The notice (GDPR art. 12) and the certificate owed when a request closes. The address
-- is read before the erasure and kept only here, until the notice is sent.
create table if not exists public.lgpd_avisos_por_enviar (
  request_id uuid primary key references public.lgpd_requests(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  email text,
  tentativas int not null default 0,
  -- Set when the request closes.
  tentar_em timestamptz not null default 'infinity',
  created_at timestamptz not null default now()
);
create index if not exists lgpd_avisos_por_enviar_org_idx
  on public.lgpd_avisos_por_enviar (organization_id);
create index if not exists lgpd_avisos_por_enviar_prontos_idx
  on public.lgpd_avisos_por_enviar (tentar_em);
alter table public.lgpd_avisos_por_enviar enable row level security;
revoke all on public.lgpd_avisos_por_enviar from anon, authenticated;
grant select, insert, update, delete on public.lgpd_avisos_por_enviar to service_role;

-- Deleting a row looks its id up in every table that points at it, and an index that starts with
-- organization_id does not serve that lookup: the whole table is read once per deleted row.
-- Creates only what is missing. Partial where the column may be null.
create or replace function public.fn_lgpd_indexar_chaves()
returns void language plpgsql set search_path = public, pg_temp as $$
declare r record;
begin
  for r in
    select c.relname as tabela, a.attname as coluna, a.attnotnull as obrigatoria
      from pg_constraint k
      join pg_class c on c.oid = k.conrelid and c.relnamespace = 'public'::regnamespace
      join lateral unnest(k.conkey, k.confkey) u(col, fcol) on true
      join pg_attribute fa on fa.attrelid = k.confrelid and fa.attnum = u.fcol and fa.attname = 'id'
      join pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.col
     where k.contype = 'f'
       and k.confrelid = any (array['public.contacts', 'public.conversations', 'public.messages', 'public.crm_leads',
             'public.crm_lead_activities', 'public.demandas', 'public.agent_cases', 'public.job_queue',
             'public.people', 'public.companies',
             -- the other roots of «clear data»
             'public.calendar_appointments', 'public.crm_tasks', 'public.orders', 'public.crm_proposals', 'public.vendas_registradas',
             'public.pagamento_recebimentos', 'public.webhook_lead_captures', 'public.voice_calls', 'public.import_batches',
             -- what a company being deleted drags along by the thousand
             'public.event_log', 'public.channel_sessions', 'public.ai_agents', 'public.crm_stages', 'public.crm_pipelines'
             ]::regclass[])
       and not exists (select 1 from pg_index i
                        where i.indrelid = k.conrelid and i.indisvalid and i.indkey[0] = a.attnum
                          and (i.indpred is null or pg_get_expr(i.indpred, i.indrelid) = format('(%s IS NOT NULL)', a.attname)))
     group by 1, 2, 3 order by 1, 2
  loop
    execute format('create index if not exists %I on public.%I (%I)%s', left(r.tabela || '_' || r.coluna, 56) || '_fk_idx',
      r.tabela, r.coluna, case when r.obrigatoria then '' else format(' where %I is not null', r.coluna) end);
  end loop;
end;
$$;
revoke all on function public.fn_lgpd_indexar_chaves() from public, anon, authenticated, service_role;
do $f$ begin perform public.fn_lgpd_indexar_chaves(); end $f$;

-- Whatever queues a file inside an erasing transaction, the file belongs to that item.
-- Also when it was already queued: BEFORE INSERT runs before ON CONFLICT.
create or replace function public.fn_lgpd_ligar_ficheiro()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_item uuid := nullif(current_setting('lgpd.apagamento', true), '')::uuid;
begin
  if v_item is not null then
    insert into lgpd_ficheiros_do_apagamento (item_id, organization_id, bucket, object_path)
    select p.id, new.organization_id, new.bucket, new.object_path
      from lgpd_apagamentos_pendentes p where p.id = v_item and p.organization_id = new.organization_id
    on conflict do nothing;
  end if;
  return new;
end;
$$;
revoke all on function public.fn_lgpd_ligar_ficheiro() from public, anon, authenticated, service_role;
drop trigger if exists trg_lgpd_ligar_ficheiro on public.storage_redaction_queue;
create trigger trg_lgpd_ligar_ficheiro before insert on public.storage_redaction_queue
  for each row execute function public.fn_lgpd_ligar_ficheiro();

-- What identifies each record, from its row in `contacts` and its extra phones.
create or replace function public.fn_lgpd_fichas(p_org uuid, p_linhas jsonb)
returns jsonb language sql stable security definer set search_path = public, extensions, pg_temp as $$
  with f as (
    select * from jsonb_to_recordset(p_linhas)
      as x(id uuid, person_id uuid, is_merged_into uuid, name text, phone_number text, email text)
  ), n as (
    select id, phone_number from f where phone_number is not null
    union all
    select cp.contact_id, cp.phone_number from contact_phones cp
     where cp.organization_id = p_org and cp.contact_id in (select id from f)
  ), t as (
    select n.id, jsonb_agg(distinct d) as telefones
      from n cross join lateral (
        select regexp_replace(v, '\D', '', 'g') as d
          from unnest(public.fn_telefone_variantes(n.phone_number)) v) y
     where length(d) >= 8
     group by n.id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', f.id, 'person_id', f.person_id, 'fundida_em', f.is_merged_into,
      'nome', nullif(lower(btrim(f.name)), ''), 'email', nullif(lower(btrim(f.email)), ''),
      'telefones', coalesce(t.telefones, '[]'::jsonb))), '[]'::jsonb)
    from f left join t using (id);
$$;
revoke all on function public.fn_lgpd_fichas(uuid, jsonb) from public, anon, authenticated, service_role;

-- Every id that means these people: records, conversations, deals, calls, cases, appointments.
create or replace function public.fn_lgpd_ids_das_fichas(
  p_org uuid, p_fichas jsonb, p_ate timestamptz default 'infinity'
) returns uuid[]
language plpgsql stable security definer
set search_path = public, extensions, pg_temp set plan_cache_mode = force_custom_plan as $$
declare
  v_contatos uuid[] := array(select (f ->> 'id')::uuid from jsonb_array_elements(p_fichas) f);
  v_tels text[] := array(select distinct t from jsonb_array_elements(p_fichas) f, jsonb_array_elements_text(f -> 'telefones') t);
  v_ids uuid[];
begin
  with conversas as (
    select id from conversations
     where organization_id = p_org and contact_id = any (v_contatos) and created_at <= p_ate
  ), negocios as (
    select l.id from crm_leads l
     where l.organization_id = p_org and l.contact_id = any (v_contatos) and l.created_at <= p_ate
    union
    -- A deal only linked through crm_lead_links that has ANOTHER owner, or names another live contact, is not theirs.
    select l.id from crm_lead_links k join crm_leads l on l.organization_id = k.organization_id and l.id = k.lead_id
     where k.organization_id = p_org and k.target_kind = 'contact' and k.target_id = any (v_contatos)
       and l.contact_id is null and l.created_at <= p_ate
       and not exists (select 1 from crm_lead_links k2
                         join contacts o on o.organization_id = k2.organization_id and o.id = k2.target_id
                        where k2.organization_id = p_org and k2.lead_id = l.id and k2.target_kind = 'contact'
                          and o.id <> all (v_contatos) and not o.is_anonymized)
  ), soltas as materialized (
    -- calls linked to nobody, on one of the numbers
    select c.id, regexp_replace(c.peer_phone, '\D', '', 'g') as numero from voice_calls c
     where c.organization_id = p_org and c.contact_id is null and c.lead_id is null and c.created_at <= p_ate
       and regexp_replace(c.peer_phone, '\D', '', 'g') = any (v_tels)
  ), chamadas as (
    select c.id from voice_calls c
     where c.organization_id = p_org and c.contact_id = any (v_contatos) and c.created_at <= p_ate
    union
    select c.id from voice_calls c join negocios n on n.id = c.lead_id
     where c.organization_id = p_org and c.contact_id is null and c.created_at <= p_ate
    union
    -- a number another live record also holds is not only theirs
    select s.id from soltas s
     where not exists (select 1 from contacts o
                        where o.organization_id = p_org and o.id <> all (v_contatos) and not o.is_anonymized
                          and regexp_replace(o.phone_number, '\D', '', 'g') = s.numero)
       and not exists (select 1 from contact_phones op
                         join contacts o on o.organization_id = op.organization_id and o.id = op.contact_id
                        where op.organization_id = p_org and op.contact_id <> all (v_contatos) and not o.is_anonymized
                          and regexp_replace(op.phone_number, '\D', '', 'g') = s.numero)
  )
  select v_contatos
      || array(select id from conversas)
      || array(select id from negocios)
      || array(select id from chamadas)
      || array(select id from agent_cases where organization_id = p_org and created_at <= p_ate
                  and conversation_id in (select id from conversas)
               union select id from agent_cases where organization_id = p_org and created_at <= p_ate
                  and lead_id in (select id from negocios))
      || array(select id from calendar_appointments where organization_id = p_org and created_at <= p_ate
                  and contact_id = any (v_contatos)
               union select id from calendar_appointments where organization_id = p_org and created_at <= p_ate
                  and conversation_id in (select id from conversas))
    into v_ids;
  return v_ids;
end;
$$;
revoke all on function public.fn_lgpd_ids_das_fichas(uuid, jsonb, timestamptz) from public, anon, authenticated, service_role;

-- The records, and every record they were merged into.
create or replace function public.fn_lgpd_titulares(p_org uuid, p_contatos uuid[])
returns uuid[] language sql stable security definer set search_path = public, pg_temp as $$
  with recursive t(id) as (
    select unnest(p_contatos)
    union
    select c.is_merged_into from contacts c join t on c.id = t.id
     where c.organization_id = p_org and c.is_merged_into is not null
  )
  select array(select id from t where id is not null);
$$;
revoke all on function public.fn_lgpd_titulares(uuid, uuid[]) from public, anon, authenticated, service_role;

-- Work about several records at once goes to one item, also across the batches of a
-- big deletion: each item costs a walk over every event of the company.
create or replace function public.fn_lgpd_enfileirar_varias(p_org uuid, p_ids uuid[], p_titulares uuid[])
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_item uuid;
begin
  update lgpd_apagamentos_pendentes p
     set ids = p.ids || p_ids,
         titulares = array(select distinct unnest(p.titulares || p_titulares)),
         juntado_em = now()
   where p.id = (select id from lgpd_apagamentos_pendentes
                  where organization_id = p_org and contact_id is null and status = 'pendente'
                    and not exige_exclusao and volta_desde is null and attempts = 0
                    and next_attempt_at <= now() and cardinality(ids) < 100000
                  order by created_at limit 1 for update skip locked)
  returning p.id into v_item;
  if v_item is null then
    insert into lgpd_apagamentos_pendentes (organization_id, ids, titulares)
    values (p_org, p_ids, p_titulares) returning id into v_item;
  end if;
  return v_item;
end;
$$;
revoke all on function public.fn_lgpd_enfileirar_varias(uuid, uuid[], uuid[]) from public, anon, authenticated, service_role;

-- Opens the work about these records while their identifiers are still there.
-- p_modo: 'anonimizar', 'antigo' (anonymised before this change) or 'excluir'.
create or replace function public.fn_lgpd_enfileirar(
  p_org uuid, p_fichas jsonb, p_modo text, p_exige boolean default false,
  p_ids uuid[] default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp set plan_cache_mode = force_custom_plan as $$
declare
  v_contatos uuid[] := array(select (f ->> 'id')::uuid from jsonb_array_elements(p_fichas) f);
  v_ids uuid[] := coalesce(p_ids, public.fn_lgpd_ids_das_fichas(p_org, p_fichas));
  v_titulares uuid[];
  v_espera timestamptz;
  v_canais uuid[] := '{}';
  v_item uuid;
begin
  v_titulares := public.fn_lgpd_titulares(p_org, v_contatos
    || array(select (f ->> 'fundida_em')::uuid from jsonb_array_elements(p_fichas) f where f ->> 'fundida_em' is not null));
  if exists (select 1 from job_queue
              where organization_id = p_org and contact_id = any (v_contatos) and status = 'running') then
    v_espera := now() + interval '1 hour';
    v_canais := array(select distinct channel_session_id from conversations
                       where organization_id = p_org and contact_id = any (v_contatos) and channel_session_id is not null);
  end if;

  if cardinality(v_contatos) > 1 and not p_exige then
    v_item := public.fn_lgpd_enfileirar_varias(p_org, v_ids, v_titulares);
    if v_espera is not null then
      update lgpd_apagamentos_pendentes
         set esperar_ate = v_espera, canais = array(select distinct unnest(canais || v_canais)) where id = v_item;
    end if;
  else
    insert into lgpd_apagamentos_pendentes as p
      (organization_id, contact_id, ids, titulares, fichas, limpar_auditoria, antigo, exige_exclusao, esperar_ate, canais)
    values (p_org, case when cardinality(v_contatos) = 1 then v_contatos[1] end, v_ids, v_titulares,
            case when p_modo = 'excluir' then '[]'::jsonb else p_fichas end,
            p_modo <> 'excluir', p_modo = 'antigo', p_exige, v_espera, v_canais)
    on conflict (organization_id, contact_id) where contact_id is not null do update set
      ids = array(select distinct unnest(p.ids || excluded.ids)),
      titulares = array(select distinct unnest(p.titulares || excluded.titulares)),
      fichas = case when p.fichas = '[]'::jsonb then excluded.fichas else p.fichas end,
      limpar_auditoria = p.limpar_auditoria or excluded.limpar_auditoria,
      antigo = p.antigo and excluded.antigo,
      exige_exclusao = excluded.exige_exclusao,
      esperar_ate = coalesce(excluded.esperar_ate, p.esperar_ate),
      canais = array(select distinct unnest(p.canais || excluded.canais)),
      status = 'pendente', attempts = 0, last_error = null, next_attempt_at = now(),
      etapa = 1, cursor_id = null, volta_desde = null, created_at = now(), juntado_em = now()
    returning p.id into v_item;
  end if;
  -- From here to COMMIT, what is queued for removal belongs to this item.
  perform set_config('lgpd.apagamento', v_item::text, true);
  return v_item;
end;
$$;
revoke all on function public.fn_lgpd_enfileirar(uuid, jsonb, text, boolean, uuid[]) from public, anon, authenticated, service_role;

-- Signed links stop with the files: the result keeps a marker, not the object.
-- Erasing people takes every export of theirs in any state, including the two
-- paths the worker writes to, which a failed run may never have recorded.
create or replace function public.fn_lgpd_enfileirar_exportacoes(
  p_org uuid, p_contatos uuid[], p_vencidas_antes_de timestamptz default null
) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n int;
begin
  with alvo as (
    select id, result from lgpd_requests
     where organization_id = p_org and request_type = 'data_request'
       and not coalesce(result, '{}'::jsonb) ? 'ficheiros_apagados_em'
       and case when p_vencidas_antes_de is null
                then contact_id = any (p_contatos) and (result is not null or attempts > 0)
                else result ? 'json_path'
                     and coalesce((result ->> 'gerado_em')::timestamptz, completed_at, created_at)
                         < p_vencidas_antes_de end
     for update
  ), fila as (
    insert into storage_redaction_queue (organization_id, request_id, bucket, object_path)
    select p_org, a.id, 'lgpd-exports', c.caminho
      from alvo a
     cross join lateral (
       select a.result ->> 'pdf_path' as caminho
       union select a.result ->> 'json_path'
       union select p_org::text || '/' || a.id::text || '/report.pdf' where p_vencidas_antes_de is null
       union select p_org::text || '/' || a.id::text || '/data.json' where p_vencidas_antes_de is null
     ) c
     where c.caminho like p_org::text || '/%'
    on conflict (bucket, object_path) do update
      set status = 'pending', attempts = 0, error_message = null, processed_at = null
  )
  update lgpd_requests r
     set result = coalesce(r.result, '{}'::jsonb) || jsonb_build_object('ficheiros_apagados_em', now())
    from alvo a where r.organization_id = p_org and r.id = a.id;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.fn_lgpd_enfileirar_exportacoes(uuid, uuid[], timestamptz)
  from public, anon, authenticated, service_role;

-- Exports live for seven days whatever state their request stopped in.
create or replace function public.fn_lgpd_expirar_exportacoes()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare o record;
begin
  for o in select distinct organization_id from lgpd_requests
            where request_type = 'data_request' and result ? 'json_path'
              and not result ? 'ficheiros_apagados_em'
              and coalesce((result ->> 'gerado_em')::timestamptz, completed_at, created_at)
                  < now() - interval '7 days'
            limit 20
  loop
    perform public.fn_lgpd_enfileirar_exportacoes(o.organization_id, null, now() - interval '7 days');
  end loop;
end;
$$;
revoke all on function public.fn_lgpd_expirar_exportacoes() from public, anon, authenticated;
grant execute on function public.fn_lgpd_expirar_exportacoes() to service_role;

-- A grouped notice cites several records and no text of any of them: it loses
-- only this person's entries. Any other notice citing them is replaced whole.
create or replace function public.fn_lgpd_aviso_agrupado(p_titulo text, p_corpo text, p_negocios jsonb, p_ids text[])
returns boolean language sql immutable set search_path = public, pg_temp as $$
  select case when jsonb_typeof(p_negocios) = 'array' then
           exists (select 1 from jsonb_array_elements(p_negocios) e where e ->> 'id' = any (p_ids))
           and exists (select 1 from jsonb_array_elements(p_negocios) e where not (e ->> 'id' = any (p_ids)))
           and not public.fn_lgpd_cita(concat_ws(' ', p_titulo, p_corpo), p_ids)
         else false end;
$$;
revoke all on function public.fn_lgpd_aviso_agrupado(text, text, jsonb, text[]) from public, anon, authenticated, service_role;
create or replace function public.fn_lgpd_sem_negocios(p_negocios jsonb, p_ids text[])
returns jsonb language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(p_negocios) e
   where not (e ->> 'id' = any (p_ids));
$$;
revoke all on function public.fn_lgpd_sem_negocios(jsonb, text[]) from public, anon, authenticated, service_role;

-- What is linked to these people by a column: cheap enough for the erasing transaction,
-- and one statement per table however many records there are.
-- p_excluidas: the records were just deleted and the foreign keys have not acted yet,
-- so the link goes in the SAME update (a second write of the row would be checked
-- against a record that is gone) and tables that cascade are left to vanish.
-- p_ate leaves alone what is newer; p_limpos are ids already cleaned.
create or replace function public.fn_lgpd_redigir(
  p_org uuid, p_fichas jsonb, p_ids uuid[], p_rotulo text, p_excluidas boolean,
  p_ate timestamptz default 'infinity', p_limpos uuid[] default '{}'
) returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
set plan_cache_mode = force_custom_plan
as $$
declare
  c_marca constant text := '(anonimizado)';
  v_fica boolean := not p_excluidas;
  v_contatos uuid[] := array(select (f ->> 'id')::uuid from jsonb_array_elements(p_fichas) f);
  v_tels text[] := array(select distinct t from jsonb_array_elements(p_fichas) f, jsonb_array_elements_text(f -> 'telefones') t);
  v_emails text[] := array(select distinct f ->> 'email' from jsonb_array_elements(p_fichas) f where f ->> 'email' is not null);
  v_conversas uuid[];
  v_negocios uuid[];
  v_chamadas uuid[];
  v_casos uuid[];
  v_compromissos uuid[];
  v_mensagens uuid[];
  v_pessoas uuid[];
  v_so_deles uuid[];
begin
  perform set_config('lgpd.a_redigir', '1', true);

  v_conversas := array(select id from conversations where organization_id = p_org and id = any (p_ids));
  v_negocios := array(select id from crm_leads where organization_id = p_org and id = any (p_ids));
  v_chamadas := array(select id from voice_calls where organization_id = p_org and id = any (p_ids));
  v_casos := array(select id from agent_cases where organization_id = p_org and id = any (p_ids));
  v_compromissos := array(select id from calendar_appointments where organization_id = p_org and id = any (p_ids));
  -- After a merge the messages belong to the record that stays and their conversation to the other.
  v_mensagens := array(select id from messages where organization_id = p_org and conversation_id = any (v_conversas)
                       union select id from messages where organization_id = p_org and contact_id = any (v_contatos));

  update crm_leads set
    contact_id = case when v_fica or contact_id <> all (v_contatos) then contact_id end,
    title = p_rotulo,
    description = null,
    custom_fields = '{}'::jsonb,
    source_metadata = '{}'::jsonb,
    tags = '{}'::text[],
    external_id = null,
    lost_reason = case when lost_reason is null then null else c_marca end,
    won_reason = null,
    nao_comercial_motivo = case when nao_comercial_motivo is null then null else c_marca end
  where organization_id = p_org and id = any (v_negocios) and id <> all (p_limpos);

  update crm_lead_activities set
    contact_id = case when v_fica or contact_id <> all (v_contatos) then contact_id end,
    payload = '{}'::jsonb, metadata = '{}'::jsonb, reason = null,
    -- An AI activity must keep the ids that prove it (ai_needs_evidence).
    evidence = case when evidence is null then null else jsonb_strip_nulls(jsonb_build_object(
      'run_ids', evidence -> 'run_ids', 'trace_ids', evidence -> 'trace_ids',
      'llm_call_ids', evidence -> 'llm_call_ids')) end
  where organization_id = p_org and (contact_id = any (v_contatos) or lead_id = any (v_negocios)) and created_at <= p_ate;
  update crm_lead_links set metadata = '{}'::jsonb
  where organization_id = p_org and lead_id = any (v_negocios) and created_at <= p_ate;
  update crm_lead_reactivations set draft = null
  where organization_id = p_org and lead_id = any (v_negocios) and proposed_at <= p_ate;
  -- The score is derived from what the person wrote; it cannot exist without its reason.
  update crm_lead_scores set ai_probability = null, ai_probability_band = null,
    ai_probability_reason = null, ai_probability_evidence = '{}'::jsonb
  where organization_id = p_org and lead_id = any (v_negocios) and updated_at <= p_ate;
  update lead_field_proposals set
    trecho = p_rotulo, valor_proposto = null, valor_anterior = null, motivo_recusa = null
  where organization_id = p_org and proposed_at <= p_ate
    and (lead_id = any (v_negocios) or conversation_id = any (v_conversas));
  update recurring_entries set name = p_rotulo
  where organization_id = p_org and crm_lead_id = any (v_negocios) and created_at <= p_ate;
  update vendas_registradas set
    contact_id = case when v_fica or contact_id <> all (v_contatos) then contact_id end,
    observacao = null, tags = '{}'::text[]
  where organization_id = p_org and (contact_id = any (v_contatos) or lead_id = any (v_negocios)) and created_at <= p_ate;

  -- Proposals: amounts and dates stay; the PDF is queued before its path goes.
  insert into storage_redaction_queue (organization_id, bucket, object_path)
  select p_org, 'propostas', pdf_path from crm_proposals
   where organization_id = p_org
     and (contact_id = any (v_contatos) or lead_id = any (v_negocios) or conversation_id = any (v_conversas)
          or message_id = any (v_mensagens))
     and created_at <= p_ate and pdf_path like p_org::text || '/%'
  on conflict (bucket, object_path) do nothing;
  update crm_proposals set
    contact_id = case when v_fica or contact_id <> all (v_contatos) then contact_id end,
    titulo = p_rotulo,
    destinatario_nome = p_rotulo,
    condicoes = null,
    pagamento = null,
    decision_reason = null,
    version_reason = null,
    ultima_falha_envio = null,
    briefing_json = '{}'::jsonb,
    resumo_comercial = null,
    rendered_snapshot = null,
    template_snapshot = null,
    secoes_editadas = null,
    pdf_path = null
  where organization_id = p_org
    and (contact_id = any (v_contatos) or lead_id = any (v_negocios) or conversation_id = any (v_conversas)
         or message_id = any (v_mensagens))
    and created_at <= p_ate;

  -- Tasks: of the person, or of a deal of the person (title is free text).
  update crm_tasks set
    contact_id = case when v_fica or contact_id <> all (v_contatos) then contact_id end,
    title = 'Tarefa anonimizada', description = null
  where organization_id = p_org
    and (contact_id = any (v_contatos) or lead_id = any (v_negocios)) and created_at <= p_ate;

  -- A conversation that went on after p_ate shows what was written since.
  update conversations set
    metadata = '{}'::jsonb, tags = '{}'::text[], last_message_preview = null,
    last_handoff_reason = null, provider_conversation_id = null, active_intent = null
  where organization_id = p_org and id = any (v_conversas) and id <> all (p_limpos)
    and coalesce(last_message_at, '-infinity') <= p_ate;
  update channel_session_groups set
    contact_id = case when v_fica or contact_id <> all (v_contatos) then contact_id end, subject = null
  where organization_id = p_org and (contact_id = any (v_contatos) or conversation_id = any (v_conversas)) and created_at <= p_ate;
  update messages set error_message = null
  where organization_id = p_org and id = any (v_mensagens) and error_message is not null and created_at <= p_ate;

  update calendar_appointments set
    title = 'Compromisso anonimizado',
    description = null,
    notes = null,
    location_details = null,
    meeting_url = null,
    meeting_last_error = null,
    meeting_delivery = '{"state": "none"}'::jsonb,
    cancellation_reason = null,
    participant_name = null,
    participant_key = null,
    guest_email = null,
    google_base_projection = null,
    google_conflict = null,
    google_pending_write = null,
    google_sync_error = null,
    service_operation_request = null
  where organization_id = p_org and id = any (v_compromissos) and id <> all (p_limpos)
    -- One that still names a record already deleted: its foreign key is about to refuse the deletion, by name.
    and (contact_id is null or exists (select 1 from contacts c where c.id = calendar_appointments.contact_id));
  update calendar_appointment_outlook set conflict_details = null, last_error = null
  where organization_id = p_org and appointment_id = any (v_compromissos) and created_at <= p_ate;

  -- What the AI read, wrote and traced.
  update ai_agent_runs set
    contact_id = case when v_fica or contact_id <> all (v_contatos) then contact_id end,
    input_text = null, output_text = null, error_message = null, abort_reason = null,
    tool_calls = case when jsonb_typeof(tool_calls) = 'array' and exists (
        select 1 from jsonb_array_elements(tool_calls) s where coalesce(s ->> 'redacted', 'false')::boolean is not true)
      then public.fn_lgpd_redigir_tool_calls(tool_calls) else tool_calls end
  where organization_id = p_org
    and (contact_id = any (v_contatos) or conversation_id = any (v_conversas)) and created_at <= p_ate;
  update ai_invocations set
    citations = '[]'::jsonb, error_payload = null, prompt_blob_path = null, response_blob_path = null
  where organization_id = p_org
    and (conversation_id = any (v_conversas) or message_id = any (v_mensagens)) and created_at <= p_ate;
  update llm_calls set
    contact_id = case when v_fica or contact_id <> all (v_contatos) then contact_id end, error_message = null
  where organization_id = p_org and contact_id = any (v_contatos) and created_at <= p_ate;
  update automation_rule_runs set
    contact_id = case when v_fica or contact_id <> all (v_contatos) then contact_id end,
    actions_result = '[]'::jsonb, error = null
  where organization_id = p_org and contact_id = any (v_contatos) and created_at <= p_ate;
  update agent_cases set
    title = p_rotulo, summary = '[resumo anonimizado]', blocker = '[bloqueio anonimizado]',
    context_snapshot = '{}'::jsonb
  where organization_id = p_org and id = any (v_casos) and id <> all (p_limpos);
  update agent_case_events set body = null, metadata = '{}'::jsonb
  where organization_id = p_org and case_id = any (v_casos) and created_at <= p_ate;
  update golden_candidates set motivo = case when motivo is null then null else c_marca end
  where organization_id = p_org and lead_id = any (v_negocios) and created_at <= p_ate;

  -- Tables that go with the record: nothing to empty when it is already deleted.
  if v_fica then
    update lead_state_transitions set reason = null
    where organization_id = p_org and contact_id = any (v_contatos) and created_at <= p_ate;
    update agent_turn_traces set error_message = null, abort_reason = null, ferramentas = '[]'::jsonb
    where organization_id = p_org
      and (contact_id = any (v_contatos) or conversation_id = any (v_conversas)) and created_at <= p_ate;
    update before_send_traces set trace = '{}'::jsonb
    where organization_id = p_org and contact_id = any (v_contatos) and created_at <= p_ate;
    update agent_case_chat_messages set body = null
    where organization_id = p_org and created_at <= p_ate
      and (contact_id = any (v_contatos) or conversation_id = any (v_conversas) or case_id = any (v_casos));
    update demandas set assunto = null, proximo_passo = null
    where organization_id = p_org and created_at <= p_ate
      and (contact_id = any (v_contatos) or lead_id = any (v_negocios) or agent_case_id = any (v_casos));
    -- Scheduled and queued work: the job keeps its references, not the text.
    update followup_enrollments set last_error = null, timing_plan = null
    where organization_id = p_org and (contact_id = any (v_contatos) or lead_id = any (v_negocios)) and started_at <= p_ate;
    -- Only rows that change are locked. A signed-in user may not write follow-up
    -- turns (fn_followup_generation_write); their payload is internal references.
    update cron_jobs set payload = public.fn_lgpd_so_referencias(payload), last_error = null
    where organization_id = p_org and contact_id = any (v_contatos) and created_at <= p_ate
      and (last_error is not null or payload is distinct from public.fn_lgpd_so_referencias(payload));
    update job_queue set payload = public.fn_lgpd_so_referencias(payload), last_error = null
    where organization_id = p_org and contact_id = any (v_contatos) and created_at <= p_ate
      and (kind <> 'followup_turn' or auth.uid() is null)
      and (last_error is not null or payload is distinct from public.fn_lgpd_so_referencias(payload));
    update campaign_recipients set
      rendered_body = null, recipient_address = null, variables = '{}'::jsonb, last_error_detail = null
    where organization_id = p_org and contact_id = any (v_contatos) and created_at <= p_ate;
  end if;
  insert into storage_redaction_queue (organization_id, bucket, object_path)
  select p_org, 'whatsapp-media', media_storage_path from send_ledger
   where organization_id = p_org and contact_id = any (v_contatos) and created_at <= p_ate
     and media_storage_path like p_org::text || '/%'
  on conflict (bucket, object_path) do nothing;
  if v_fica then
    update send_ledger set media_storage_path = null, last_error = null
    where organization_id = p_org and contact_id = any (v_contatos) and created_at <= p_ate;
  end if;

  -- Orders keep amounts, currency, status, dates and the order number.
  update orders o set
    contact_id = case when v_fica then o.contact_id end,
    payload = public.fn_lgpd_sem_identificadores(coalesce(o.payload, '{}'::jsonb), f.pessoais)
      - 'customer' - 'customer_name' - 'customer_email' - 'customer_phone' - 'shipping_address'
      - 'billing_address' - 'contact_identification',
    customer_external_id = null, tracking_code = null
  from (select (x ->> 'id')::uuid as id, array(select jsonb_array_elements_text(x -> 'telefones'))
               || array_remove(array[x ->> 'email', x ->> 'nome'], null) as pessoais
          from jsonb_array_elements(p_fichas) x) f
  where o.organization_id = p_org and o.contact_id = f.id and o.created_at <= p_ate;

  -- Calls of the person, including the ones made before the record existed.
  update voice_calls set
    contact_id = case when v_fica or contact_id <> all (v_contatos) then contact_id end,
    peer_phone = p_rotulo, transcript = null, metadata = '{}'::jsonb,
    owner_user_id = null, created_by = null
  where organization_id = p_org and id = any (v_chamadas) and id <> all (p_limpos);

  -- Captures and ad clicks.
  update webhook_lead_captures set
    contact_id = case when v_fica or contact_id <> all (v_contatos) then contact_id end,
    captured_name = null, captured_email = null, captured_phone = null,
    fields = '{}'::jsonb, utm = '{}'::jsonb, user_agent = null, remote_ip = null, reject_reason = null
  where organization_id = p_org and received_at <= p_ate
    and (contact_id = any (v_contatos) or lead_id = any (v_negocios)
         -- a capture linked to nobody: exact e-mail or number of the whole field
         or (contact_id is null and lead_id is null
             and (lower(btrim(captured_email)) = any (v_emails)
                  or regexp_replace(captured_phone, '\D', '', 'g') = any (v_tels))));
  update channel_comments set
    contact_id = case when v_fica or contact_id <> all (v_contatos) then contact_id end,
    author_id = 'removido', author_username = null, author_name = null,
    text = case when text is null then null else '[comentário anonimizado]' end
  where organization_id = p_org and contact_id = any (v_contatos) and created_at <= p_ate;
  -- Notices kept by reference go with the batched half when there are many records.
  if cardinality(p_ids) <= 100 then
    update agent_inbox_items t set title = 'Contato anonimizado.', body = null, negocios = '[]'::jsonb
    where organization_id = p_org and ref_id = any (p_ids) and t.title <> 'Contato anonimizado.' and created_at <= p_ate
      and not public.fn_lgpd_aviso_agrupado(t.title, t.body, t.negocios, p_ids::text[]);
  end if;
  -- A Google click row is only its identifiers, and must keep one: it goes whole.
  delete from google_ads_click_refs where organization_id = p_org and contact_id = any (v_contatos) and created_at <= p_ate;
  -- meta_ads_click_refs: the 9681 triggers on `contacts` already clear the
  -- click identity and keep the campaign keys.
  update ad_conversion_dispatches set detail = null
  where organization_id = p_org and lead_id = any (v_negocios) and created_at <= p_ate;

  -- The B2B person record, when no other live record uses it.
  v_pessoas := array(select distinct (f ->> 'person_id')::uuid from jsonb_array_elements(p_fichas) f where f ->> 'person_id' is not null);
  v_so_deles := array(
    select unnest(v_pessoas)
    except
    select person_id from contacts
     where organization_id = p_org and person_id = any (v_pessoas) and id <> all (v_contatos) and not is_anonymized);
  -- The anonymisation trigger (0449) may have named it already: one label, not two.
  update people set full_name = case when full_name = 'Pessoa anonimizada #' || left(id::text, 8) then full_name else p_rotulo end,
    normalized_name = null, email = null, notes = null
  where organization_id = p_org and id = any (v_so_deles);
  update company_people set notes = null, job_title = null, department = null
  where organization_id = p_org and person_id = any (v_so_deles) and num_nonnulls(notes, job_title, department) > 0;
  -- A company keeps its contacts details unless they are exactly this person's
  -- and nobody else is linked to it.
  update companies co set
    email = case when lower(btrim(co.email)) = any (v_emails) then null else co.email end,
    phone = case when regexp_replace(co.phone, '\D', '', 'g') = any (v_tels) then null else co.phone end
  where co.organization_id = p_org
    and (lower(btrim(co.email)) = any (v_emails) or regexp_replace(co.phone, '\D', '', 'g') = any (v_tels))
    and not exists (select 1 from company_people cp
                     where cp.organization_id = p_org and cp.company_id = co.id
                       and cp.person_id <> all (v_pessoas));

  -- What only the anonymisation cascade and its own triggers reached; a delete
  -- needs it too. A no-op after them.
  insert into storage_redaction_queue (organization_id, bucket, object_path)
  select distinct p_org, 'internal-media', a.storage_path from crm_lead_attachments a
   where a.organization_id = p_org and a.lead_id = any (v_negocios) and a.created_at <= p_ate and a.storage_path <> ''
  on conflict (bucket, object_path) do update
    set status = 'pending', attempts = 0, processed_at = null, error_message = null;
  delete from crm_lead_attachments a
   where a.organization_id = p_org and a.lead_id = any (v_negocios) and a.created_at <= p_ate;
  insert into storage_redaction_queue (organization_id, bucket, object_path)
  select p_org, 'whatsapp-media', media_storage_path from messages
   where organization_id = p_org and id = any (v_mensagens) and created_at <= p_ate
     and media_storage_path like p_org::text || '/%'
  on conflict (bucket, object_path) do nothing;
  -- The suppression itself (hash) stays: it is what keeps the number out.
  update campaign_suppressions set
    contact_id = case when v_fica then contact_id end, address_tail = null, reason = null
  where organization_id = p_org and contact_id = any (v_contatos) and created_at <= p_ate;
  with sal as (
    select id, coalesce(suppression_salt, gen_random_bytes(32)) as sal from prospecting_candidates
     where organization_id = p_org and contact_id = any (v_contatos) and place_id not like 'redacted:%' and created_at <= p_ate
  )
  update prospecting_candidates p set
    contact_id = case when v_fica then p.contact_id end,
    suppression_salt = sal.sal,
    suppression_place = hmac(convert_to(p.place_id, 'UTF8'), sal.sal, 'sha256'),
    suppression_phone = case when p.phone is null then null
      else hmac(convert_to(p.phone, 'UTF8'), sal.sal, 'sha256') end,
    place_id = 'redacted:' || p.id::text, phone = null,
    data = jsonb_build_object('key', 'redacted:' || p.id::text),
    status = 'skipped', service_boundary = null, error = null
  from sal where p.organization_id = p_org and p.id = sal.id;
  update import_rows set
    contact_id = case when v_fica then contact_id end,
    raw_data = '{}'::jsonb, normalized_data = '{}'::jsonb, error = null
  where organization_id = p_org and (contact_id = any (v_contatos) or person_id = any (v_so_deles)) and created_at <= p_ate;
  -- Exports already generated are the person's whole file: queued for removal.
  perform public.fn_lgpd_enfileirar_exportacoes(p_org, v_contatos);
  update lgpd_requests r set
    contact_id = case when v_fica then r.contact_id end,
    request_payload = public.fn_lgpd_sem_identificadores(r.request_payload, f.pessoais),
    error_message = null
  from (select (x ->> 'id')::uuid as id, array(select jsonb_array_elements_text(x -> 'telefones'))
               || array_remove(array[x ->> 'email', x ->> 'nome'], null) as pessoais
          from jsonb_array_elements(p_fichas) x) f
  where r.organization_id = p_org and r.contact_id = f.id and r.created_at <= p_ate;

  perform set_config('lgpd.a_redigir', '', true);
end;
$$;
revoke all on function public.fn_lgpd_redigir(uuid, jsonb, uuid[], text, boolean, timestamptz, uuid[])
  from public, anon, authenticated, service_role;

-- Empties what is linked to one item's record and notes when: rows a transaction was
-- still inserting at that moment are looked for again at the closing.
create or replace function public.fn_lgpd_redigir_item(p_item uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare i lgpd_apagamentos_pendentes%rowtype;
begin
  select * into i from lgpd_apagamentos_pendentes where id = p_item;
  perform set_config('lgpd.apagamento', p_item::text, true);
  perform public.fn_lgpd_redigir(i.organization_id, i.fichas, i.ids,
    coalesce((select display_name from contacts where organization_id = i.organization_id and id = i.contact_id),
             'Contato anonimizado'), false);
  update lgpd_apagamentos_pendentes set apagado_em = clock_timestamp() where id = p_item;
end;
$$;
revoke all on function public.fn_lgpd_redigir_item(uuid) from public, anon, authenticated, service_role;

-- An erasure is not an edit: undoing an import keeps the people and companies edited after
-- it, and tells by `updated_at`.
create or replace function public.fn_lgpd_apagar_nao_e_editar()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  new.updated_at := old.updated_at;
  return new;
end;
$$;
revoke all on function public.fn_lgpd_apagar_nao_e_editar() from public, anon, authenticated, service_role;
drop trigger if exists trg_zz_lgpd_apagar_nao_e_editar on public.people;
create trigger trg_zz_lgpd_apagar_nao_e_editar before update on public.people
  for each row when (current_setting('lgpd.a_redigir', true) = '1')
  execute function public.fn_lgpd_apagar_nao_e_editar();
drop trigger if exists trg_zz_lgpd_apagar_nao_e_editar on public.companies;
create trigger trg_zz_lgpd_apagar_nao_e_editar before update on public.companies
  for each row when (current_setting('lgpd.a_redigir', true) = '1')
  execute function public.fn_lgpd_apagar_nao_e_editar();

-- Rows another transaction was inserting while the person was erased: neither side saw
-- the other. Only what is dated up to the erasure; later writes meet the guards below.
create or replace function public.fn_lgpd_redigir_atrasados(p_org uuid, p_contato uuid, p_ate timestamptz)
returns void language sql security definer set search_path = public, pg_temp as $$
  -- the guard on `messages` empties the row and queues its file
  update messages set body = body, media_url = null
   where organization_id = p_org and contact_id = p_contato and coalesce(sent_at, created_at) <= p_ate
     and (body is distinct from '[mensagem anonimizada]' or media_storage_path is not null) and num_nonnulls(body, media_storage_path) > 0;
  update lead_checkpoints set rolling_summary = '[resumo anonimizado]', commitments = '[]'::jsonb,
         objections = '[]'::jsonb, next_action = null, declaracao = null
   where organization_id = p_org and contact_id = p_contato and created_at <= p_ate and rolling_summary <> '[resumo anonimizado]';
  update lead_notes set headline = '(anonimizado)', body = '(anonimizado)', embedding = null
   where organization_id = p_org and contact_id = p_contato and created_at <= p_ate and body <> '(anonimizado)';
  update lead_state set next_action = null, qualification = '{}'::jsonb
   where organization_id = p_org and contact_id = p_contato and updated_at <= p_ate;
  insert into storage_redaction_queue (organization_id, bucket, object_path)
  select p_org, 'whatsapp-media', n.media_storage_path
    from conversation_notes n join conversations c on c.organization_id = n.organization_id and c.id = n.conversation_id
   where n.organization_id = p_org and c.contact_id = p_contato and n.created_at <= p_ate
     and n.media_storage_path like p_org::text || '/%'
  on conflict (bucket, object_path) do nothing;
  update conversation_notes n set body = '[nota interna anonimizada]', media_storage_path = null,
         media_mime = null, media_size_bytes = null
    from conversations c
   where c.organization_id = n.organization_id and c.id = n.conversation_id
     and n.organization_id = p_org and c.contact_id = p_contato and n.created_at <= p_ate
     and n.body <> '[nota interna anonimizada]';
$$;
revoke all on function public.fn_lgpd_redigir_atrasados(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;

-- When the person wrote again after p_desde; null if never.
create or replace function public.fn_lgpd_regresso(p_org uuid, p_contato uuid, p_desde timestamptz)
returns timestamptz language sql stable security definer set search_path = public, pg_temp as $$
  select min(coalesce(sent_at, created_at)) from messages
   where organization_id = p_org and contact_id = p_contato and direction = 'inbound'
     and coalesce(sent_at, created_at) > p_desde;
$$;
revoke all on function public.fn_lgpd_regresso(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;

create or replace function public.fn_lgpd_avisar_apagamento(p_item uuid, p_gravidade text)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
  select p.organization_id, 'job_dead', p_gravidade, 'Apagamento de dados por concluir',
         'Uma limpeza de dados pessoais não terminou. Peça a quem instalou o sistema para a verificar.',
         'lgpd_apagamento', p.id
    from lgpd_apagamentos_pendentes p
   where p.id = p_item
     and not exists (select 1 from agent_inbox_items a
                      where a.organization_id = p.organization_id and a.ref_id = p.id
                        and a.status = 'open' and a.severity = p_gravidade);
$$;
revoke all on function public.fn_lgpd_avisar_apagamento(uuid, text) from public, anon, authenticated, service_role;

-- A request is finished only when nothing of its person is left: items of the record, of
-- the records it absorbed and of the ones deleted since, and the files of all of them.
-- What gave up sends it back to review, where approving it resumes the work.
create or replace function public.fn_lgpd_concluir_pedidos()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  -- Items with only files left.
  for r in
    select p.id, coalesce(bool_or(q.status = 'failed'), false) as falhou, coalesce(bool_or(q.status = 'pending'), false) as falta
      from lgpd_apagamentos_pendentes p
      left join lgpd_ficheiros_do_apagamento f on f.item_id = p.id
      left join storage_redaction_queue q on q.bucket = f.bucket and q.object_path = f.object_path
     where p.status = 'pendente' and p.etapa = 11 group by p.id
  loop
    if r.falhou then
      update lgpd_apagamentos_pendentes set status = 'falhado', last_error = 'ficheiro por apagar' where id = r.id;
      perform public.fn_lgpd_avisar_apagamento(r.id, 'critical');
    elsif not r.falta then
      delete from lgpd_apagamentos_pendentes where id = r.id;
    end if;
  end loop;

  for r in
    select x.id, x.organization_id, x.pessoa,
           coalesce(i.falhou, false) or coalesce(q.falhou, false) or cardinality(x.pessoa) = 0 as falhou,
           coalesce(i.falta, false) or coalesce(q.falta, false) or w.falta as falta
      from (select id, organization_id, updated_at,
                   array_remove(array[contact_id, (result ->> 'contact_id')::uuid], null) as pessoa
              from lgpd_requests where status = 'processing' and result ? 'aguarda_vinculos') x
      cross join lateral (
        select bool_or(p.status = 'falhado') as falhou, bool_or(p.status = 'pendente') as falta
          from lgpd_apagamentos_pendentes p where p.organization_id = x.organization_id and p.titulares && x.pessoa) i
      cross join lateral (
        select bool_or(s.status = 'failed') as falhou, bool_or(s.status = 'pending') as falta
          from storage_redaction_queue s
         where s.organization_id = x.organization_id and s.request_id = x.id and s.status in ('pending', 'failed')) q
      -- The raw webhook log is emptied by its own pass (9804). Only what was queued up to the mark counts: another
      -- erasure that comes later does not hold this one.
      cross join lateral (
        select exists (select 1 from lgpd_arquivo_a_esvaziar a
                        where a.organization_id = x.organization_id and a.created_at <= x.updated_at) as falta) w
  loop
    if r.falhou then
      update lgpd_requests set status = 'pending_review', error_message = 'apagamento_por_concluir',
             result = result - 'aguarda_vinculos'
       where id = r.id and status = 'processing';
    elsif not r.falta then
      update lgpd_requests set status = 'completed', completed_at = now(), error_message = null,
             result = result - 'aguarda_vinculos'
       where id = r.id and status = 'processing';
      if found then
        insert into api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
        values (r.organization_id, 'lgpd.erasure_finished', 'lgpd_request', r.id, true,
                jsonb_build_object('contact_id', r.pessoa[1]));
        -- Now, and only now, the notice and the certificate are true.
        update lgpd_avisos_por_enviar set tentar_em = now() where request_id = r.id;
      end if;
    end if;
  end loop;
  -- No notice is owed for a request that ended any other way.
  delete from lgpd_avisos_por_enviar a using lgpd_requests q
   where q.id = a.request_id and q.status in ('failed', 'refused', 'expired');
end;
$$;
revoke all on function public.fn_lgpd_concluir_pedidos() from public, anon, authenticated;
grant execute on function public.fn_lgpd_concluir_pedidos() to service_role;

-- What became of the notice and the certificate goes into the request; with p_fim the
-- address goes, in the same transaction.
create or replace function public.fn_lgpd_registar_aviso(p_pedido uuid, p_org uuid, p_resultado jsonb, p_fim boolean)
returns void language sql security definer set search_path = public, pg_temp as $$
  update lgpd_requests set result = coalesce(result, '{}'::jsonb) || p_resultado
   where id = p_pedido and organization_id = p_org;
  delete from lgpd_avisos_por_enviar where p_fim and request_id = p_pedido and organization_id = p_org;
$$;
revoke all on function public.fn_lgpd_registar_aviso(uuid, uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.fn_lgpd_registar_aviso(uuid, uuid, jsonb, boolean) to service_role;

-- The next notice owed. Counted before it is sent: one that kills its process still ends.
create or replace function public.fn_lgpd_reclamar_aviso()
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a record;
begin
  loop
    select v.*, r.received_at, r.scope, r.request_payload, coalesce(r.result, '{}'::jsonb) as result into a
      from lgpd_avisos_por_enviar v
      join lgpd_requests r on r.id = v.request_id and r.organization_id = v.organization_id and r.status = 'completed'
     where v.tentar_em <= now()
     order by v.tentar_em limit 1 for update of v skip locked;
    if not found then return null; end if;
    if a.tentativas < 5 then
      update lgpd_avisos_por_enviar set tentativas = tentativas + 1, tentar_em = now() + interval '10 minutes'
       where request_id = a.request_id;
      return jsonb_build_object('request_id', a.request_id, 'organization_id', a.organization_id, 'email', a.email,
        'received_at', a.received_at, 'scope', a.scope, 'execucao', a.request_payload -> 'execucao',
        'art12_notice', a.result -> 'art12_notice');
    end if;
    perform public.fn_lgpd_registar_aviso(a.request_id, a.organization_id,
      '{"art12_notice":"falha_no_envio","atestado":{"erro":"tentativas_esgotadas"}}'::jsonb || a.result, true);
  end loop;
end;
$$;
revoke all on function public.fn_lgpd_reclamar_aviso() from public, anon, authenticated;
grant execute on function public.fn_lgpd_reclamar_aviso() to service_role;

-- Out of attempts. One bad row must not hold everyone deleted with it: an item about
-- several records is halved until only the part that fails is left.
create or replace function public.fn_lgpd_desistir(p_item uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare i lgpd_apagamentos_pendentes%rowtype;
begin
  select * into i from lgpd_apagamentos_pendentes where id = p_item for update;
  if not found or i.status <> 'pendente' then return; end if;
  if i.contact_id is null and cardinality(i.ids) > 1 then
    insert into lgpd_apagamentos_pendentes (organization_id, ids, titulares, last_error, created_at, juntado_em, esperar_ate, canais)
    values (i.organization_id, i.ids[cardinality(i.ids) / 2 + 1 :], i.titulares, i.last_error, i.created_at, i.juntado_em, i.esperar_ate, i.canais);
    update lgpd_apagamentos_pendentes
       set ids = i.ids[: cardinality(i.ids) / 2], attempts = 0, etapa = 1, cursor_id = null, volta_desde = null, next_attempt_at = now()
     where id = p_item;
    return;
  end if;
  update lgpd_apagamentos_pendentes set status = 'falhado' where id = p_item;
  perform public.fn_lgpd_avisar_apagamento(p_item, 'critical');
  perform public.fn_lgpd_concluir_pedidos();
end;
$$;
revoke all on function public.fn_lgpd_desistir(uuid) from public, anon, authenticated, service_role;

-- Claims the next item and COUNTS THE ATTEMPT before any work, in a transaction
-- of its own: an item that kills its process still runs out of attempts.
create or replace function public.fn_lgpd_reclamar_apagamento()
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  loop
    select id, attempts into r from lgpd_apagamentos_pendentes
     where status = 'pendente' and next_attempt_at <= now()
     order by antigo, next_attempt_at, created_at limit 1 for update skip locked;
    if not found then return null; end if;
    if r.attempts < 5 then
      update lgpd_apagamentos_pendentes
         set attempts = attempts + 1, next_attempt_at = now() + make_interval(mins => 5 * (attempts + 1))
       where id = r.id;
      return r.id;
    end if;
    perform public.fn_lgpd_desistir(r.id);
  end loop;
end;
$$;
revoke all on function public.fn_lgpd_reclamar_apagamento() from public, anon, authenticated;
grant execute on function public.fn_lgpd_reclamar_apagamento() to service_role;

-- A pass cut by the statement limit rolls back; the caller records it here.
create or replace function public.fn_lgpd_apagamento_cortado(p_item uuid, p_erro text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update lgpd_apagamentos_pendentes set last_error = left(p_erro, 300) where id = p_item;
  perform public.fn_lgpd_avisar_apagamento(p_item, 'warn');
end;
$$;
revoke all on function public.fn_lgpd_apagamento_cortado(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_lgpd_apagamento_cortado(uuid, text) to service_role;

-- For each table that cites people by id only: which rows may change, how, and the test
-- for "cites them". $1 company, $2 ids, $3 the same as text, $4 nothing newer than this.
create or replace function public.fn_lgpd_regra_de_citacao(
  p_tabela text, p_muitos boolean, out muda text, out pode text, out cita text
) language plpgsql immutable set search_path = public, pg_temp as $$
declare
  -- A few ids: look for each. Many: take the ids out of the text and look them up.
  c_cita constant text := case when p_muitos
    then $q$exists (select 1 from regexp_matches(lower(%s), '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', 'g') m where m[1]::uuid = any ($2))$q$
    else 'public.fn_lgpd_cita(%s, $3)' end;
begin
  pode := 'true';
  case p_tabela
    when 'agent_inbox_items' then
      muda := $q$negocios = case when public.fn_lgpd_aviso_agrupado(t.title, t.body, t.negocios, $3)
                              then public.fn_lgpd_sem_negocios(t.negocios, $3) else '[]'::jsonb end,
        title = case when public.fn_lgpd_aviso_agrupado(t.title, t.body, t.negocios, $3)
                     then t.title else 'Contato anonimizado.' end,
        body = case when public.fn_lgpd_aviso_agrupado(t.title, t.body, t.negocios, $3) then t.body end$q$;
      pode := $q$t.title <> 'Contato anonimizado.'$q$;
      cita := '(t.ref_id = any ($2) or ' || format(c_cita, $q$concat_ws(' ', t.title, t.body, t.negocios::text)$q$) || ')';
    when 'event_log' then
      -- Pending events are not altered: the item waits for them and cleans them once processed.
      -- `conteudo_esvaziado_em` is what the resend routes read (9761).
      muda := $q$payload = public.fn_lgpd_so_referencias(t.payload), last_error = null,
        metadata = public.fn_lgpd_so_referencias(t.metadata)
                   || jsonb_build_object('conteudo_esvaziado_em', now())$q$;
      pode := $q$t.status in ('done','dead') and t.event_type not like 'lgpd.%' and not t.metadata ? 'conteudo_esvaziado_em'$q$;
      cita := '(t.entity_id = any ($2) or ' || format(c_cita, 't.payload::text') || ')';
    when 'job_queue' then
      muda := 'payload = public.fn_lgpd_so_referencias(t.payload), last_error = null';
      pode := $q$t.status in ('done','failed','dead')$q$;
      cita := format(c_cita, 't.payload::text');
    when 'cron_jobs' then
      muda := 'payload = public.fn_lgpd_so_referencias(t.payload), last_error = null';
      cita := format(c_cita, 't.payload::text');
    when 'agent_turn_traces' then
      muda := $q$error_message = null, abort_reason = null, ferramentas = '[]'::jsonb$q$;
      cita := format(c_cita, 'to_jsonb(t)::text');
    when 'automation_rule_runs' then
      muda := $q$actions_result = '[]'::jsonb, error = null$q$;
      cita := format(c_cita, 't.actions_result::text');
    when 'idempotency_keys' then
      muda := $q$response_body = '{"redacted": true}'::jsonb$q$;
      cita := format(c_cita, 't.response_body::text');
    when 'incidents' then
      muda := 'payload = public.fn_lgpd_so_referencias(t.payload), resolution_note = null';
      cita := format(c_cita, 't.payload::text');
    when 'merge_queue' then
      muda := $q$trigger_payload = public.fn_lgpd_so_referencias(t.trigger_payload),
        resolution = public.fn_lgpd_so_referencias(t.resolution)$q$;
      cita := '(t.candidates && $2 or ' || format(c_cita, $q$concat_ws(' ', t.trigger_payload::text, t.resolution::text)$q$) || ')';
  end case;
  pode := pode || ' and t.created_at < $4';
end;
$$;
revoke all on function public.fn_lgpd_regra_de_citacao(text, boolean) from public, anon, authenticated, service_role;

-- Free text on the anonymised record itself.
create or replace function public.fn_lgpd_esvaziar_ficha(p_org uuid, p_contato uuid)
returns void language sql security definer set search_path = public, pg_temp as $$
  update contacts set
    ai_authorized_reason = case when ai_authorized_reason is null then null else '(anonimizado)' end,
    blocked_reason = case when blocked_reason is null then null else '(anonimizado)' end,
    client_tag_by_system = null
  where organization_id = p_org and id = p_contato and is_anonymized;
$$;
revoke all on function public.fn_lgpd_esvaziar_ficha(uuid, uuid) from public, anon, authenticated, service_role;

-- One pass over one claimed item. First the rows that only CITE the person, found by id
-- (never by name), in blocks walked by primary key, until the time budget is spent.
-- Then the closing, in one transaction: nobody still writing, no event still to be
-- processed, what was written behind the walk, and the files. A pass that advances
-- gives its attempt back; one that keeps being cut works in smaller blocks.
-- 'mais' = call again, 'adiado' = waiting, 'feito', 'falhou'.
create or replace function public.fn_lgpd_apagamento_passo(p_item uuid, p_ms int default 2000)
returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  -- event_log last: it is the one that keeps growing.
  c_tabelas constant text[] := array['agent_inbox_items', 'job_queue', 'cron_jobs', 'agent_turn_traces',
    'automation_rule_runs', 'idempotency_keys', 'incidents', 'merge_queue', 'event_log'];
  i lgpd_apagamentos_pendentes%rowtype;
  v_ficha contacts%rowtype;
  v_agulhas text[];
  v_muitos boolean;
  v_ate timestamptz := 'infinity';
  v_regra record;
  v_tabela text;
  v_bloco int;
  v_lidas int;
  v_ultima uuid;
  v_ids uuid[];
  v_escritores text[];
  v_espera interval;
  v_ha boolean;
  v_de int;
  v_inicio timestamptz := clock_timestamp();
begin
  select * into i from lgpd_apagamentos_pendentes where id = p_item for update;
  if not found or i.status <> 'pendente' then return 'feito'; end if;
  v_bloco := greatest(5000 >> greatest(i.attempts - 1, 0), 100);
  -- Files queued by this pass belong to the item.
  perform set_config('lgpd.apagamento', i.id::text, true);
  begin
    select * into v_ficha from contacts where organization_id = i.organization_id and id = i.contact_id;
    if v_ficha.is_anonymized then
      -- What is dated after the person wrote again is not part of this erasure.
      v_ate := coalesce(public.fn_lgpd_regresso(i.organization_id, i.contact_id,
        case when i.antigo then v_ficha.anonymized_at else i.created_at end), 'infinity');
    end if;

    -- A new walk: a transaction it does not see may write behind the cursor.
    if i.volta_desde is null or i.volta_desde > pg_snapshot_xmin(pg_current_snapshot()) then
      i.volta_desde := pg_snapshot_xmin(pg_current_snapshot());
      i.etapa := 1;
      i.cursor_id := null;
      if i.antigo then
        perform public.fn_lgpd_redigir(i.organization_id, i.fichas, i.ids,
          coalesce(v_ficha.display_name, 'Contato anonimizado'), false, v_ate);
        if v_ate = 'infinity' then perform public.fn_lgpd_esvaziar_ficha(i.organization_id, i.contact_id); end if;
      end if;
    end if;
    v_de := i.etapa;
    v_agulhas := array(select x::text from unnest(i.ids) x);
    v_muitos := cardinality(i.ids) > 20;

    while i.etapa <= array_length(c_tabelas, 1) loop
      v_regra := public.fn_lgpd_regra_de_citacao(c_tabelas[i.etapa], v_muitos);
      execute format($q$
        with b as materialized (
          select id from public.%1$I
           where organization_id = $1 and ($5::uuid is null or id > $5) order by id limit $6
        ), u as (
          update public.%1$I t set %2$s from b where t.id = b.id and %3$s and %4$s returning 1
        )
        select count(*), (array_agg(id order by id desc))[1] from b$q$,
        c_tabelas[i.etapa], v_regra.muda, v_regra.pode, v_regra.cita)
        into v_lidas, v_ultima using i.organization_id, i.ids, v_agulhas, v_ate, i.cursor_id, v_bloco;
      if v_lidas < v_bloco then
        i.etapa := i.etapa + 1;
        i.cursor_id := null;
      else
        i.cursor_id := v_ultima;
      end if;
      exit when clock_timestamp() - v_inicio >= make_interval(secs => p_ms / 1000.0);
    end loop;
    -- The closing gets a pass of its own unless there is time left.
    if i.etapa < 10 or (v_de < 10 and clock_timestamp() - v_inicio >= make_interval(secs => p_ms / 1000.0)) then
      update lgpd_apagamentos_pendentes
         set etapa = i.etapa, cursor_id = i.cursor_id, volta_desde = i.volta_desde,
             attempts = 0, last_error = null, next_attempt_at = now()
       where id = i.id;
      return 'mais';
    end if;

    if i.etapa = 10 then
      -- Who may still write about this person: an AI turn that was running, or a
      -- transaction still open. One that hangs is waited for an hour, no longer.
      if i.esperar_ate > now() and (v_ficha.id is null or exists (
           select 1 from job_queue
            where organization_id = i.organization_id and contact_id = i.contact_id and status = 'running')) then
        v_espera := interval '2 minutes';
      elsif now() < i.juntado_em + interval '1 hour' then
        v_escritores := array(
          select distinct l.virtualtransaction from pg_locks l join pg_class c on c.oid = l.relation
           where l.database = (select oid from pg_database where datname = current_database())
             and l.mode = 'RowExclusiveLock' and l.granted and l.pid <> pg_backend_pid()
             and c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p'));
        while exists (select 1 from pg_locks where locktype = 'virtualxid' and virtualxid = any (v_escritores)) loop
          if clock_timestamp() - v_inicio >= make_interval(secs => greatest(p_ms, 1000) / 1000.0) then
            v_espera := interval '1 minute';
            exit;
          end if;
          perform pg_sleep(0.05);
        end loop;
      end if;
      if v_espera is null then
        v_regra := public.fn_lgpd_regra_de_citacao('event_log', v_muitos);
        execute format($q$select exists (select 1 from public.event_log t
            where t.organization_id = $1 and t.status in ('pending','processing')
              and t.event_type not like 'lgpd.%%' and t.created_at < $4 and %s)$q$, v_regra.cita)
          into v_ha using i.organization_id, i.ids, v_agulhas, v_ate;
        if v_ha and i.created_at < now() - interval '7 days' then
          raise exception 'eventos por tratar ha mais de 7 dias';
        elsif v_ha then
          v_espera := interval '5 minutes';
        end if;
      end if;
      if v_espera is not null then
        update lgpd_apagamentos_pendentes
           set etapa = 10, cursor_id = null, volta_desde = i.volta_desde, antigo = false,
               attempts = 0, last_error = null, next_attempt_at = now() + v_espera
         where id = i.id;
        return 'adiado';
      end if;

      -- What a transaction still open at the erasure had already written, or a turn that
      -- was running changed, in the rows linked to the person.
      if v_ficha.is_anonymized and i.apagado_em is not null then
        v_ids := public.fn_lgpd_ids_das_fichas(i.organization_id, i.fichas, least(i.apagado_em, v_ate));
        perform public.fn_lgpd_redigir(i.organization_id, i.fichas, v_ids,
          coalesce(v_ficha.display_name, 'Contato anonimizado'), false, least(i.apagado_em, v_ate),
          case when i.esperar_ate is null or v_ate < 'infinity' then i.ids else '{}'::uuid[] end);
        perform public.fn_lgpd_redigir_atrasados(i.organization_id, i.contact_id, least(i.apagado_em, v_ate));
        if not v_ids <@ i.ids then
          update lgpd_apagamentos_pendentes
             set ids = array(select distinct unnest(i.ids || v_ids)), etapa = 1, cursor_id = null, volta_desde = null,
                 attempts = 0, last_error = null, next_attempt_at = now()
           where id = i.id;
          return 'mais';
        end if;
      elsif v_ficha.id is null and i.esperar_ate is not null then
        -- The record is gone; its deals stay, and the turn may have written on them.
        perform public.fn_lgpd_redigir(i.organization_id, '[]'::jsonb,
          array(select id from crm_leads where organization_id = i.organization_id and id = any (i.ids) and contact_id is null),
          'Contato anonimizado', false, i.created_at);
      end if;
      -- The copies kept for the anti-repetition window have no link to anybody: the ones
      -- the turn recorded go, unless the same text was sent to someone else.
      if cardinality(i.canais) > 0 then
        delete from outbound_copies c
         where c.organization_id = i.organization_id and c.channel_session_id = any (i.canais) and c.sent_at >= i.created_at
           and not exists (select 1 from messages m
                            where m.organization_id = i.organization_id and m.channel_session_id = c.channel_session_id
                              and m.direction = 'outbound' and m.created_at >= i.created_at - interval '1 hour'
                              and public.fn_lgpd_resumo_da_copia(m.body) = c.normalized_hash);
      end if;

      -- The audit row, its action, author and date always stay. Only the entries
      -- whose entity is this person lose personal data.
      if i.limpar_auditoria and i.contact_id is not null then
        update api_audit_log set metadata = public.fn_lgpd_so_referencias(metadata)
         where organization_id = i.organization_id
           and resource_type = 'contact' and resource_id = i.contact_id;
        -- A repair of the data (9812) keeps the words that were on the deal.
        update api_audit_log set metadata = public.fn_lgpd_so_referencias(metadata)
         where organization_id = i.organization_id and action = 'data.repaired'
           and resource_type = 'crm_lead' and resource_id = any (i.ids);
      end if;

      -- Everything written since the walk began, wherever its id fell.
      foreach v_tabela in array c_tabelas loop
        v_regra := public.fn_lgpd_regra_de_citacao(v_tabela, v_muitos);
        execute format('update public.%1$I t set %2$s where t.organization_id = $1 and age(t.xmin) <= $5 and %3$s and %4$s',
                       v_tabela, v_regra.muda, v_regra.pode, v_regra.cita)
          using i.organization_id, i.ids, v_agulhas, v_ate, age(i.volta_desde::xid);
      end loop;

      update contacts
         set source_metadata = coalesce(source_metadata, '{}'::jsonb) || '{"vinculos_redigidos": true}'::jsonb
       where organization_id = i.organization_id and id = i.contact_id and is_anonymized;
    end if;

    -- Nothing left but the files: the personal data goes now.
    update lgpd_apagamentos_pendentes
       set etapa = 11, cursor_id = null, antigo = false, fichas = '[]'::jsonb,
           attempts = 0, last_error = null, next_attempt_at = now() + interval '1 hour'
     where id = i.id;
    perform public.fn_lgpd_concluir_pedidos();
    return case when exists (select 1 from lgpd_apagamentos_pendentes where id = i.id) then 'adiado' else 'feito' end;
  exception when others then
    update lgpd_apagamentos_pendentes set last_error = left(sqlerrm, 300) where id = p_item;
    if i.attempts >= 5 then perform public.fn_lgpd_desistir(p_item); end if;
    return 'falhou';
  end;
end;
$$;
revoke all on function public.fn_lgpd_apagamento_passo(uuid, int) from public, anon, authenticated;
grant execute on function public.fn_lgpd_apagamento_passo(uuid, int) to service_role;

-- A request about a record already anonymised, or work that gave up: take it up again
-- from the start and finish what is left, also when the record was deleted since.
create or replace function public.fn_lgpd_retomar_apagamento(p_org uuid, p_contato uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c contacts%rowtype;
  v_item uuid;
begin
  update storage_redaction_queue q
     set status = 'pending', attempts = 0, error_message = null, processed_at = null
   where q.organization_id = p_org and q.status = 'failed'
     and (exists (select 1 from lgpd_ficheiros_do_apagamento f join lgpd_apagamentos_pendentes p on p.id = f.item_id
                   where f.bucket = q.bucket and f.object_path = q.object_path and p.titulares @> array[p_contato])
          or q.request_id in (select id from lgpd_requests
                               where organization_id = p_org and p_contato in (contact_id, (result ->> 'contact_id')::uuid)));
  update lgpd_apagamentos_pendentes
     set status = 'pendente', attempts = 0, last_error = null, next_attempt_at = now(),
         etapa = 1, cursor_id = null, volta_desde = null
   where organization_id = p_org and status = 'falhado' and titulares @> array[p_contato];

  select * into c from contacts where organization_id = p_org and id = p_contato and is_anonymized;
  if not found then return; end if;
  v_item := public.fn_lgpd_enfileirar(p_org, public.fn_lgpd_fichas(p_org, jsonb_build_array(to_jsonb(c))), 'anonimizar');
  perform public.fn_lgpd_redigir_item(v_item);
end;
$$;
revoke all on function public.fn_lgpd_retomar_apagamento(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_lgpd_retomar_apagamento(uuid, uuid) to service_role;

-- Records anonymised before this change: queued here, worked in batches.
create or replace function public.fn_lgpd_enfileirar_anonimizados_antigos()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare c contacts%rowtype;
begin
  for c in select * from contacts
            where is_anonymized and not coalesce(source_metadata, '{}'::jsonb) ? 'vinculos_redigidos'
              and not exists (select 1 from lgpd_apagamentos_pendentes p
                               where p.organization_id = contacts.organization_id and p.contact_id = contacts.id)
  loop
    perform public.fn_lgpd_enfileirar(c.organization_id,
      public.fn_lgpd_fichas(c.organization_id, jsonb_build_array(to_jsonb(c))), 'antigo');
  end loop;
end;
$$;
revoke all on function public.fn_lgpd_enfileirar_anonimizados_antigos() from public, anon, authenticated;
grant execute on function public.fn_lgpd_enfileirar_anonimizados_antigos() to service_role;

-- Anonymisation: identifiers are taken at the flip (the cascade erases them next);
-- the linked rows are redacted at COMMIT, after the cascade has counted and queued
-- its own. Both stay inside the caller's transaction. Only the server can anonymise
-- (request worker or the administration button), so both clean the audit entries.
create or replace function public.fn_lgpd_ficha_anonimizada()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_item uuid;
  v_fichas jsonb := public.fn_lgpd_fichas(old.organization_id, jsonb_build_array(to_jsonb(old)));
begin
  v_item := public.fn_lgpd_enfileirar(old.organization_id, v_fichas, 'anonimizar');
  -- The cascade unlinks the orders before COMMIT, where nothing can find them any more:
  -- their free keys are cleaned now, while still linked. The order and its values stay.
  update orders o set payload = public.fn_lgpd_sem_identificadores(o.payload,
      array(select jsonb_array_elements_text(v_fichas -> 0 -> 'telefones'))
        || array_remove(array[v_fichas -> 0 ->> 'email', v_fichas -> 0 ->> 'nome'], null))
   where o.organization_id = old.organization_id and o.contact_id = old.id and o.payload is not null;
  -- The cascade queues the photo before the flip.
  insert into lgpd_ficheiros_do_apagamento (item_id, organization_id, bucket, object_path)
  select v_item, q.organization_id, q.bucket, q.object_path from storage_redaction_queue q
   where q.organization_id = old.organization_id and q.object_path = old.avatar_storage_path
  on conflict do nothing;
  -- Sent copies have no link column: matched to this person's own messages, now.
  perform public.fn_lgpd_apagar_copias_enviadas(new.organization_id, new.id);
  return null;
end;
$$;
revoke all on function public.fn_lgpd_ficha_anonimizada() from public, anon, authenticated, service_role;

create or replace function public.fn_lgpd_vinculos_ao_confirmar()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_item uuid;
begin
  select id into v_item from public.lgpd_apagamentos_pendentes
   where organization_id = new.organization_id and contact_id = new.id;
  if v_item is null then return null; end if;
  perform public.fn_lgpd_redigir_item(v_item);
  perform public.fn_lgpd_esvaziar_ficha(new.organization_id, new.id);
  return null;
end;
$$;
revoke all on function public.fn_lgpd_vinculos_ao_confirmar() from public, anon, authenticated, service_role;

-- Redacts records that this same transaction then has to delete: COMMIT fails if one is left.
create or replace function public.fn_lgpd_preparar_exclusao(p_org uuid, p_contatos uuid[])
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_fichas jsonb := public.fn_lgpd_fichas(p_org, (
    select jsonb_agg(jsonb_build_object('id', x.id, 'person_id', c.person_id, 'is_merged_into', c.is_merged_into,
                                        'name', c.name, 'phone_number', c.phone_number, 'email', c.email))
      from unnest(p_contatos) x(id) left join contacts c on c.organization_id = p_org and c.id = x.id));
  v_item uuid;
begin
  -- A standing appointment or a reservation: its foreign key refuses the deletion, by name, so there is nothing to prepare.
  if exists (select 1 from calendar_appointments where organization_id = p_org and contact_id = any (p_contatos)
              and (status <> 'cancelled' or service_occurrence_id is not null)) then return; end if;
  v_item := public.fn_lgpd_enfileirar(p_org, v_fichas, 'excluir', true);
  perform public.fn_lgpd_redigir(p_org, v_fichas, (select ids from lgpd_apagamentos_pendentes where id = v_item),
                                 'Contato anonimizado', false);
end;
$$;
revoke all on function public.fn_lgpd_preparar_exclusao(uuid, uuid[]) from public, anon, authenticated, service_role;

-- Every deletion of records, one at a time or ten thousand in a statement. It runs ONCE
-- per statement, for the first row, before the foreign keys act (row triggers fire by
-- name, and RI_ConstraintTrigger comes after): links are still there to be followed, and
-- no record of the statement is deleted or changed behind its back.
create or replace function public.fn_lgpd_fichas_apagadas()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
  v_item uuid;
  v_ids uuid[];
  v_absorvidas uuid[];
  v_suporte jsonb;
begin
  if old.id is distinct from (select a.id from apagadas a limit 1) then return null; end if;
  for r in
    select a.organization_id, array_agg(a.id) as ids,
           jsonb_agg(jsonb_build_object('id', a.id, 'person_id', a.person_id, 'is_merged_into', a.is_merged_into,
                                        'name', a.name, 'phone_number', a.phone_number, 'email', a.email)) as linhas
      from apagadas a
     -- A company being deleted takes everything with it.
     where exists (select 1 from organizations o where o.id = a.organization_id)
     group by a.organization_id
  loop
    r.linhas := public.fn_lgpd_fichas(r.organization_id, r.linhas);
    -- Records these absorbed hold the same people: they go too, or the foreign key would
    -- bring them back to the lists with name and number.
    v_absorvidas := array(select id from contacts
                           where organization_id = r.organization_id and is_merged_into = any (r.ids));

    v_ids := public.fn_lgpd_ids_das_fichas(r.organization_id, r.linhas);
    -- Prepared by this transaction: the record is gone now, and what was linked meanwhile joins it.
    v_item := null;
    update lgpd_apagamentos_pendentes
       set exige_exclusao = false, ids = array(select distinct unnest(ids || v_ids))
     where organization_id = r.organization_id and exige_exclusao and ids @> r.ids
    returning id into v_item;
    if v_item is null then
      v_item := public.fn_lgpd_enfileirar(r.organization_id, r.linhas, 'excluir', false, v_ids);
    end if;
    perform set_config('lgpd.apagamento', v_item::text, true);
    perform public.fn_lgpd_redigir(r.organization_id, r.linhas, v_ids, 'Contato anonimizado', true);
    -- The photo, as the anonymisation does it: only a path this product gives to a record's photo.
    perform public.fn_fila_de_remocao_de_arquivo(a.organization_id, null, 'whatsapp-media', a.avatar_storage_path)
       from apagadas a
      where a.organization_id = r.organization_id
        and (a.avatar_storage_path = a.organization_id || '/avatars/' || a.id || '.jpg'
             or a.avatar_storage_path ~ ('^' || a.organization_id
                  || '/avatars/manual/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg)$'));

    -- One entry per deletion a person asked for, in the same transaction. A signed-in
    -- user deleting a record never touches the entries that were there.
    if auth.uid() is not null and pg_trigger_depth() = 1 then
      v_suporte := public.fn_support_context();
      if v_suporte ->> 'organization_id' is distinct from r.organization_id::text then
        v_suporte := null;
      end if;
      insert into api_audit_log
        (organization_id, actor_user_id, action, resource_type, resource_id, request_id,
         acting_as_platform_admin, metadata)
      select r.organization_id, auth.uid(), 'contact.deleted', 'contact', x.id,
        nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-request-id',
        v_suporte is not null and v_suporte ->> 'agency_id' is null,
        jsonb_build_object('actor_type', 'user') || coalesce(jsonb_strip_nulls(jsonb_build_object(
          'support_session_id', v_suporte -> 'id', 'support_access_mode', v_suporte -> 'access_mode',
          'support_auth_session_id', v_suporte -> 'auth_session_id', 'agency_id', v_suporte -> 'agency_id')),
          '{}'::jsonb)
        from unnest(r.ids) x(id);
    end if;

    if cardinality(v_absorvidas) > 0 then
      perform public.fn_lgpd_preparar_exclusao(r.organization_id, v_absorvidas);
      -- What fn_apagar_contato_com_historico does for the record itself: a merge leaves
      -- the absorbed conversation in place when both had one on the same channel.
      update calendar_appointments set contact_id = null, conversation_id = null
       where organization_id = r.organization_id and contact_id = any (v_absorvidas)
         and status = 'cancelled' and service_occurrence_id is null;
      delete from messages where organization_id = r.organization_id and contact_id = any (v_absorvidas);
      delete from conversations where organization_id = r.organization_id and contact_id = any (v_absorvidas);
      delete from contacts where organization_id = r.organization_id and id = any (v_absorvidas);
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function public.fn_lgpd_fichas_apagadas() from public, anon, authenticated, service_role;

-- The fingerprint kept in `outbound_copies` (lib/agent-engine/spinning/engine.ts).
create or replace function public.fn_lgpd_resumo_da_copia(p_texto text)
returns text language sql immutable set search_path = public, extensions, pg_temp as $$
  select encode(sha256(convert_to(btrim(regexp_replace(regexp_replace(
    lower(p_texto), 'https://meet\.google\.com/[a-z0-9-]+/?', '[meet-link]', 'g'), '\s+', ' ', 'g')), 'UTF8')), 'hex');
$$;
-- It reads nothing, and the index below runs it as whoever inserts the message.
revoke all on function public.fn_lgpd_resumo_da_copia(text) from public, anon;
grant execute on function public.fn_lgpd_resumo_da_copia(text) to authenticated, service_role;

-- A copy kept for the anti-repetition window goes when it is this person's text and
-- nobody else was sent the same one. "The same" is what the copy itself keeps: the fingerprint of the text without
-- capitals and with single spaces. It is asked alone, never with the text next to it: with the text the planner takes
-- the trigram index and reads every row of a common greeting.
create index if not exists outbound_copies_resumo_idx
  on public.outbound_copies (organization_id, channel_session_id, normalized_hash);
create index if not exists messages_resumo_enviado_idx
  on public.messages (organization_id, public.fn_lgpd_resumo_da_copia(body)) where direction = 'outbound';
create or replace function public.fn_lgpd_apagar_copias_enviadas(p_org uuid, p_contato uuid)
returns void language sql security definer set search_path = public, extensions, pg_temp as $$
  with textos as materialized (
    select t.channel_session_id, t.resumo
      from (select distinct m.channel_session_id, public.fn_lgpd_resumo_da_copia(m.body) as resumo from messages m
             where m.organization_id = p_org and m.contact_id = p_contato
               and m.direction = 'outbound' and m.body is not null) t
     where not exists (select 1 from messages o
                        where o.organization_id = p_org and o.contact_id <> p_contato and o.direction = 'outbound'
                          and public.fn_lgpd_resumo_da_copia(o.body) = t.resumo)
  )
  delete from outbound_copies c using textos t
   where c.organization_id = p_org and c.channel_session_id = t.channel_session_id and c.normalized_hash = t.resumo;
$$;
revoke all on function public.fn_lgpd_apagar_copias_enviadas(uuid, uuid)
  from public, anon, authenticated, service_role;

-- Rows that only a conversation links to the person lose the link when it is deleted (it
-- goes before the record), so they are emptied as it goes. Once per statement, like above.
create or replace function public.fn_lgpd_conversas_apagadas()
returns trigger language plpgsql security definer
set search_path = public, pg_temp set plan_cache_mode = force_custom_plan as $$
declare r record;
begin
  if old.id is distinct from (select a.id from apagadas a limit 1) then return null; end if;
  for r in
    select a.organization_id, array_agg(a.id) as ids, array_agg(distinct a.contact_id) filter (where a.contact_id is not null) as contatos
      from apagadas a
     where exists (select 1 from organizations o where o.id = a.organization_id)
     group by a.organization_id
  loop
    perform set_config('lgpd.a_redigir', '1', true);
    -- messages are deleted before their conversation: the copies were handled by their own trigger
    update ai_agent_runs set conversation_id = null, input_text = null, output_text = null, error_message = null,
      abort_reason = null, tool_calls = public.fn_lgpd_redigir_tool_calls(tool_calls)
    where organization_id = r.organization_id and conversation_id = any (r.ids);
    update ai_invocations set conversation_id = null,
      citations = '[]'::jsonb, error_payload = null, prompt_blob_path = null, response_blob_path = null
    where organization_id = r.organization_id and conversation_id = any (r.ids);
    update agent_turn_traces set conversation_id = null, error_message = null, abort_reason = null, ferramentas = '[]'::jsonb
    where organization_id = r.organization_id and conversation_id = any (r.ids);
    perform set_config('lgpd.a_redigir', '', true);
    -- What cites them is queued, unless the deletion of their record already did it.
    r.ids := array(select unnest(r.ids) except select unnest(ids) from lgpd_apagamentos_pendentes
                    where organization_id = r.organization_id and exige_exclusao);
    if cardinality(r.ids) > 0 then
      perform public.fn_lgpd_enfileirar_varias(r.organization_id,
        r.ids || array(select id from agent_cases where organization_id = r.organization_id and conversation_id = any (r.ids)),
        public.fn_lgpd_titulares(r.organization_id, r.contatos));
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function public.fn_lgpd_conversas_apagadas() from public, anon, authenticated, service_role;

create or replace function public.fn_lgpd_mensagens_apagadas()
returns trigger language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  -- EXECUTE: planned for the size of THIS statement, not for the first one the connection ran.
  execute $q$
    delete from outbound_copies c
     using (select t.organization_id, t.channel_session_id, t.resumo
              from (select distinct organization_id, channel_session_id, public.fn_lgpd_resumo_da_copia(body) as resumo
                      from apagadas where direction = 'outbound' and body is not null) t
             -- A company being deleted takes everything with it.
             where exists (select 1 from organizations g where g.id = t.organization_id)
               and not exists (select 1 from messages o
                                where o.organization_id = t.organization_id and o.direction = 'outbound'
                                  and public.fn_lgpd_resumo_da_copia(o.body) = t.resumo)
             offset 0) t
     where c.organization_id = t.organization_id and c.channel_session_id = t.channel_session_id
       and c.normalized_hash = t.resumo$q$;
  return null;
end;
$$;
revoke all on function public.fn_lgpd_mensagens_apagadas() from public, anon, authenticated, service_role;

drop trigger if exists trg_lgpd_vinculos_ao_anonimizar on public.contacts;
create trigger trg_lgpd_vinculos_ao_anonimizar
  after update of is_anonymized on public.contacts
  for each row when (new.is_anonymized and not old.is_anonymized)
  execute function public.fn_lgpd_ficha_anonimizada();

drop trigger if exists trg_lgpd_vinculos_ao_confirmar on public.contacts;
create constraint trigger trg_lgpd_vinculos_ao_confirmar
  after update on public.contacts
  deferrable initially deferred
  for each row when (new.is_anonymized and not old.is_anonymized)
  execute function public.fn_lgpd_vinculos_ao_confirmar();

-- The capital letter is what puts these before "RI_ConstraintTrigger_a_*".
drop trigger if exists "A_lgpd_fichas_apagadas" on public.contacts;
create trigger "A_lgpd_fichas_apagadas"
  after delete on public.contacts referencing old table as apagadas
  for each row execute function public.fn_lgpd_fichas_apagadas();

drop trigger if exists "A_lgpd_conversas_apagadas" on public.conversations;
create trigger "A_lgpd_conversas_apagadas"
  after delete on public.conversations referencing old table as apagadas
  for each row execute function public.fn_lgpd_conversas_apagadas();

drop trigger if exists trg_lgpd_mensagens_apagadas on public.messages;
create trigger trg_lgpd_mensagens_apagadas
  after delete on public.messages
  referencing old table as apagadas
  for each statement execute function public.fn_lgpd_mensagens_apagadas();

-- Deleting through the product: redact while messages, conversations and deals are
-- still linked. It is only ever half of a deletion: COMMIT fails unless the record
-- was really deleted in the same transaction, so the caller's own policies on
-- `contacts` decide, and a direct call erases nothing. It answers the same for a
-- record that does not exist and for one the caller does not see.
create or replace function public.fn_lgpd_antes_de_apagar(p_contato uuid, p_org uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and not (
       (p_org in (select public.fn_user_org_ids()) or public.fn_is_platform_admin_full())
       and (public.fn_role_at_least(p_org, 'agent') or public.fn_is_platform_admin_full())
       and public.fn_support_write_allowed(p_org)) then
    return false;
  end if;
  perform public.fn_lgpd_preparar_exclusao(p_org, array[p_contato]);
  return true;
end;
$$;
revoke all on function public.fn_lgpd_antes_de_apagar(uuid, uuid) from public, anon;
grant execute on function public.fn_lgpd_antes_de_apagar(uuid, uuid) to authenticated, service_role;

-- Definer: it looks at the records WITHOUT the caller's row security.
create or replace function public.fn_lgpd_exigir_exclusao()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.lgpd_apagamentos_pendentes p
              where p.id = new.id
                and (p.exige_exclusao or exists (select 1 from public.contacts c
                      where c.organization_id = p.organization_id and c.id = any (p.ids)))) then
    raise exception 'contact_delete_not_allowed' using errcode = '42501';
  end if;
  return null;
end;
$$;
revoke all on function public.fn_lgpd_exigir_exclusao() from public, anon, authenticated, service_role;

drop trigger if exists trg_lgpd_exigir_exclusao on public.lgpd_apagamentos_pendentes;
create constraint trigger trg_lgpd_exigir_exclusao
  after insert or update of exige_exclusao on public.lgpd_apagamentos_pendentes
  deferrable initially deferred
  for each row when (new.exige_exclusao)
  execute function public.fn_lgpd_exigir_exclusao();

-- A cancelled appointment is detached from the record before the delete (9405), so
-- the trigger above can no longer find it: it is redacted as it is detached.
create or replace function public.fn_apagar_contato_com_historico(
  p_contact_id uuid,
  p_organization_id uuid
)
returns boolean
language plpgsql
volatile
security invoker
set search_path to 'public', 'pg_temp'
as $$
begin
  perform public.fn_lgpd_antes_de_apagar(p_contact_id, p_organization_id);

  update public.calendar_appointments
     set contact_id = null,
         conversation_id = null,
         title = 'Compromisso anonimizado',
         description = null,
         notes = null,
         location_details = null,
         meeting_url = null,
         cancellation_reason = null,
         participant_name = null,
         participant_key = null,
         guest_email = null
   where contact_id = p_contact_id
     and organization_id = p_organization_id
     and status = 'cancelled'
     and service_occurrence_id is null;

  -- RESTRICT (#752): history goes before the record, in the same transaction.
  delete from public.messages
   where contact_id = p_contact_id
     and organization_id = p_organization_id;

  delete from public.conversations
   where contact_id = p_contact_id
     and organization_id = p_organization_id;

  delete from public.contacts
   where id = p_contact_id
     and organization_id = p_organization_id;

  -- No such record for this caller: undo everything and answer the same either way.
  if not found then
    raise exception using errcode = 'LG001';
  end if;
  return true;
exception when sqlstate 'LG001' then
  return false;
end;
$$;
revoke execute on function public.fn_apagar_contato_com_historico(uuid, uuid) from public, anon;
grant  execute on function public.fn_apagar_contato_com_historico(uuid, uuid) to authenticated, service_role;

-- Notices about a data subject request (incomplete copy, erasure that gave up) are
-- for whoever administers the company: enforced here, not only on screen.
drop policy if exists agent_inbox_items_lgpd_so_admin on public.agent_inbox_items;
create policy agent_inbox_items_lgpd_so_admin on public.agent_inbox_items
  as restrictive for all
  using (coalesce(ref_kind, '') not in ('lgpd_request', 'lgpd_apagamento')
         or (select public.fn_is_platform_admin())
         or public.fn_role_at_least(organization_id, 'admin'));

-- Whether what is written at p_quando still belongs to the erasure: the person has not
-- written again by then, or the turn writing it began before.
create or replace function public.fn_lgpd_continua_apagado(
  p_org uuid, p_contato uuid, p_apagado timestamptz, p_quando timestamptz default clock_timestamp()
) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.fn_lgpd_regresso(p_org, p_contato, p_apagado) > p_quando, true)
      or exists (select 1 from job_queue
                  where contact_id = p_contato and status = 'running' and organization_id = p_org and created_at < p_apagado);
$$;
revoke all on function public.fn_lgpd_continua_apagado(uuid, uuid, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;

-- A turn still running, a late webhook or an automation may write after the person was
-- erased: the row is kept (ids, dates, cost), its content is not. An erased record may
-- come back and write again, and that stays: once it did, nothing is emptied except what
-- is dated before the erasure. What a person of the team writes is never touched.
create or replace function public.fn_lgpd_texto_depois_do_apagamento()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_contato uuid := new.contact_id;
  v_apagado timestamptz;
begin
  if current_setting('lgpd.a_redigir', true) = '1' then return new; end if;
  if v_contato is null and tg_table_name <> 'crm_lead_activities' then
    select contact_id into v_contato from public.conversations
     where organization_id = new.organization_id and id = new.conversation_id;
  end if;
  select anonymized_at into v_apagado from public.contacts
   where organization_id = new.organization_id and id = v_contato and is_anonymized;
  if v_apagado is null then return new; end if;
  -- Each branch names the columns of its own table only.
  if tg_table_name = 'messages' then
    if coalesce(new.sent_at, new.created_at) > v_apagado and new.sent_via not in ('ai', 'automation', 'system') then
      return new;
    end if;
    if new.media_storage_path like new.organization_id::text || '/%' then
      -- The file joins the work still open about the person, if any.
      perform set_config('lgpd.apagamento', coalesce((select id::text from public.lgpd_apagamentos_pendentes
        where organization_id = new.organization_id and contact_id = v_contato), ''), true);
      insert into public.storage_redaction_queue (organization_id, bucket, object_path)
      values (new.organization_id, 'whatsapp-media', new.media_storage_path)
      on conflict (bucket, object_path) do nothing;
    end if;
    if new.body is not null then new.body := '[mensagem anonimizada]'; end if;
    new.media_url := null;
    new.media_mime := null;
    new.media_size_bytes := null;
    new.media_storage_path := null;
    new.media_derived_text := null;
    new.error_message := null;
    new.external_id := null;
  elsif tg_table_name = 'ai_agent_runs' then
    if not public.fn_lgpd_continua_apagado(new.organization_id, v_contato, v_apagado, new.created_at) then return new; end if;
    new.input_text := null;
    new.output_text := null;
    new.error_message := null;
    new.abort_reason := null;
    new.tool_calls := public.fn_lgpd_redigir_tool_calls(new.tool_calls);
  else
    if coalesce(new.performed_at, new.created_at) > v_apagado
       and (new.actor_kind is distinct from 'ai'
            or not public.fn_lgpd_continua_apagado(new.organization_id, v_contato, v_apagado,
                                                   coalesce(new.performed_at, new.created_at))) then
      return new;
    end if;
    new.payload := '{}'::jsonb;
    new.metadata := '{}'::jsonb;
    new.reason := null;
    new.evidence := case when new.evidence is null then null else jsonb_strip_nulls(jsonb_build_object(
      'run_ids', new.evidence -> 'run_ids', 'trace_ids', new.evidence -> 'trace_ids',
      'llm_call_ids', new.evidence -> 'llm_call_ids')) end;
  end if;
  return new;
end;
$$;
revoke all on function public.fn_lgpd_texto_depois_do_apagamento() from public, anon, authenticated, service_role;

drop trigger if exists trg_zz_lgpd_depois_do_apagamento on public.messages;
create trigger trg_zz_lgpd_depois_do_apagamento
  before insert or update of body, media_url, media_storage_path, media_derived_text, error_message, external_id
  on public.messages for each row execute function public.fn_lgpd_texto_depois_do_apagamento();
drop trigger if exists trg_zz_lgpd_depois_do_apagamento on public.ai_agent_runs;
create trigger trg_zz_lgpd_depois_do_apagamento
  before insert or update of input_text, output_text, error_message, abort_reason, tool_calls
  on public.ai_agent_runs for each row execute function public.fn_lgpd_texto_depois_do_apagamento();
drop trigger if exists trg_zz_lgpd_depois_do_apagamento on public.crm_lead_activities;
create trigger trg_zz_lgpd_depois_do_apagamento
  before insert or update of payload, metadata, reason, evidence
  on public.crm_lead_activities for each row execute function public.fn_lgpd_texto_depois_do_apagamento();

-- The same for every other table a turn writes to.
-- $0: what each column of content becomes ($rotulo is the label of the record). $1: the column that names the author; empty
-- when only the AI writes there. $2: the authors that are not a person: '' none named,
-- '*' any, or a list.
create or replace function public.fn_lgpd_vazio_depois_do_apagamento()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v jsonb;
  v_autor text;
  v_contato uuid;
  v_conversa uuid;
  v_negocio uuid;
  v_apagado timestamptz;
  v_ficheiro text;
  v_rotulo text := 'Contato anonimizado';
begin
  if current_setting('lgpd.a_redigir', true) = '1' then return new; end if;
  v := to_jsonb(new);
  v_autor := v ->> tg_argv[1];
  if not (case tg_argv[2] when '' then v_autor is null when '*' then v_autor is not null
                          else v_autor = any (string_to_array(tg_argv[2], ',')) end) then
    return new;
  end if;

  v_contato := (v ->> 'contact_id')::uuid;
  v_conversa := (v ->> 'conversation_id')::uuid;
  v_negocio := (v ->> 'lead_id')::uuid;
  if v_contato is null and v_conversa is null and v ? 'case_id' then
    select conversation_id, lead_id into v_conversa, v_negocio from public.agent_cases
     where organization_id = new.organization_id and id = (v ->> 'case_id')::uuid;
  end if;
  if v_contato is null and v_conversa is not null then
    select contact_id into v_contato from public.conversations
     where organization_id = new.organization_id and id = v_conversa;
  end if;
  if v_contato is null and v_negocio is not null then
    select contact_id into v_contato from public.crm_leads
     where organization_id = new.organization_id and id = v_negocio;
  end if;

  if v_contato is not null then
    select anonymized_at, display_name into v_apagado, v_rotulo from public.contacts
     where organization_id = new.organization_id and id = v_contato and is_anonymized;
    if v_apagado is null
       or not public.fn_lgpd_continua_apagado(new.organization_id, v_contato, v_apagado) then return new; end if;
  -- The record was deleted and the turn knew one of its deals.
  elsif v_negocio is null or not exists (
      select 1 from public.lgpd_apagamentos_pendentes
       where organization_id = new.organization_id and v_negocio = any (ids)) then
    return new;
  end if;

  v_ficheiro := coalesce(v ->> 'media_storage_path', v ->> 'pdf_path');
  if v_ficheiro like new.organization_id::text || '/%' then
    perform set_config('lgpd.apagamento', coalesce((select id::text from public.lgpd_apagamentos_pendentes
      where organization_id = new.organization_id and contact_id = v_contato), ''), true);
    insert into public.storage_redaction_queue (organization_id, bucket, object_path)
    values (new.organization_id, case when v ->> 'pdf_path' is null then 'whatsapp-media' else 'propostas' end, v_ficheiro)
    on conflict (bucket, object_path) do nothing;
  end if;
  -- Only columns that say something: an empty one stays as it was.
  return jsonb_populate_record(new, (
    select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(replace(tg_argv[0], '"$rotulo"', to_json(v_rotulo)::text)::jsonb) e
     where v -> e.key <> 'null'::jsonb));
end;
$$;
revoke all on function public.fn_lgpd_vazio_depois_do_apagamento() from public, anon, authenticated, service_role;

do $guardas$
declare r record;
begin
  for r in select * from (values
    ('lead_checkpoints', 'insert or update', '', '',
     '{"rolling_summary":"[resumo anonimizado]","commitments":[],"objections":[],"next_action":null,"declaracao":null}'),
    ('lead_state', 'insert or update', '', '', '{"next_action":null,"qualification":{}}'),
    ('lead_state_transitions', 'insert', '', '', '{"reason":null}'),
    ('lead_notes', 'insert or update', '', '', '{"headline":"(anonimizado)","body":"(anonimizado)","embedding":null}'),
    ('agent_cases', 'insert or update', '', '',
     '{"title":"$rotulo","summary":"[resumo anonimizado]","blocker":"[bloqueio anonimizado]","context_snapshot":{}}'),
    ('agent_case_events', 'insert', 'actor_kind', 'agent,system', '{"body":null,"metadata":{}}'),
    ('agent_case_chat_messages', 'insert or update', 'author_kind', 'ai', '{"body":null}'),
    ('agent_turn_traces', 'insert or update', '', '', '{"error_message":null,"abort_reason":null,"ferramentas":[]}'),
    ('before_send_traces', 'insert', '', '', '{"trace":{}}'),
    ('llm_calls', 'insert or update', '', '', '{"error_message":null}'),
    ('passagens_de_atendimento', 'insert or update', '', '',
     '{"title":null,"body":"$rotulo","content":null,"notes":null,"tentativas":[]}'),
    ('contact_field_proposals', 'insert', '', '', '{"trecho":null,"valor_proposto":"(anonimizado)","valor_anterior":null}'),
    ('lead_field_proposals', 'insert', '', '', '{"trecho":"(anonimizado)","valor_proposto":null,"valor_anterior":null}'),
    ('demandas', 'insert', '', '', '{"assunto":null,"proximo_passo":null}'),
    ('crm_lead_scores', 'insert or update', '', '',
     '{"ai_probability":null,"ai_probability_band":null,"ai_probability_reason":null,"ai_probability_evidence":{}}'),
    ('crm_lead_reactivations', 'insert or update', '', '', '{"draft":null}'),
    -- People write here too: only what nobody signed.
    ('crm_tasks', 'insert', 'created_by', '', '{"title":"Tarefa anonimizada","description":null}'),
    ('conversation_notes', 'insert', 'created_by_user_id', '',
     '{"body":"[nota interna anonimizada]","media_storage_path":null,"media_mime":null,"media_size_bytes":null}'),
    ('crm_proposals', 'insert or update', 'drafted_by_agent_id', '*',
     '{"titulo":"$rotulo","destinatario_nome":"$rotulo","condicoes":null,"pagamento":null,"version_reason":null,"ultima_falha_envio":null,"briefing_json":{},"resumo_comercial":null,"rendered_snapshot":null,"template_snapshot":null,"secoes_editadas":null,"pdf_path":null}'),
    ('calendar_appointments', 'insert', 'created_by_kind', 'ai,system',
     '{"title":"Compromisso anonimizado","description":null,"notes":null,"location_details":null,"participant_name":null,"participant_key":null,"guest_email":null}'),
    ('crm_leads', 'insert', 'created_by_user_id', '',
     '{"title":"$rotulo","description":null,"custom_fields":{},"source_metadata":{}}')
  ) v(tabela, quando, autor, nao_pessoas, vazio)
  loop
    -- A fresh install creates lead_field_proposals later, with this trigger beside it.
    continue when to_regclass('public.' || r.tabela) is null;
    execute format('drop trigger if exists trg_zz_lgpd_depois_do_apagamento on public.%I', r.tabela);
    execute format('create trigger trg_zz_lgpd_depois_do_apagamento before %s on public.%I for each row '
      || 'execute function public.fn_lgpd_vazio_depois_do_apagamento(%L, %L, %L)', r.quando, r.tabela, r.vazio, r.autor, r.nao_pessoas);
  end loop;
end $guardas$;

-- The list of conversations shows the last message: it may show only one that survived.
create or replace function public.fn_lgpd_previa_depois_do_apagamento()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_apagado timestamptz;
begin
  if current_setting('lgpd.a_redigir', true) = '1' then return new; end if;
  select anonymized_at into v_apagado from public.contacts
   where organization_id = new.organization_id and id = new.contact_id and is_anonymized;
  if v_apagado is not null and not exists (
       select 1 from public.messages
        where organization_id = new.organization_id and conversation_id = new.id
          and coalesce(sent_at, created_at) > v_apagado and sent_via not in ('ai', 'automation', 'system')) then
    new.last_message_preview := null;
  end if;
  return new;
end;
$$;
revoke all on function public.fn_lgpd_previa_depois_do_apagamento() from public, anon, authenticated, service_role;
drop trigger if exists trg_zz_lgpd_previa on public.conversations;
create trigger trg_zz_lgpd_previa before insert or update of last_message_preview on public.conversations
  for each row when (new.last_message_preview is not null)
  execute function public.fn_lgpd_previa_depois_do_apagamento();

-- The pass over records anonymised before this change is queued, not run here.
select public.fn_lgpd_enfileirar_anonimizados_antigos();
