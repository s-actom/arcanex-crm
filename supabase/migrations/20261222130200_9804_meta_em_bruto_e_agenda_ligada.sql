-- manifest: **Raw webhook bodies are admin-only and reached by erasure; colleagues no longer receive the identity of another member's connected calendar.** Busy times stay visible to everyone.
--
-- Mirrored in the `supabase/baseline.sql` appendix.

-- 1. Raw webhook bodies are read by the organization admin (or the installation admin) only.
--    The NAME is kept: the baseline body recreates the old policy when the name is missing.
alter policy webhook_events_log_tenant_read on public.webhook_events_log to authenticated
  using (organization_id in (select public.fn_orgs_com_papel('admin')) or (select public.fn_is_platform_admin()));

-- 2. An erasure request reaches the raw body. A delivery not processed yet is the only copy of the messages of
--    OTHER people in the same batch: it is flagged and emptied when it closes.
alter table public.webhook_events_log add column if not exists esvaziar_ao_fechar boolean not null default false;

-- The record's triggers only write down WHAT to look for: scanning the bodies once per deleted record made an import
-- undo of 2000 rows exceed the request time limit. The retention cron (`webhook-log-retention`) empties the bodies.
create table if not exists public.lgpd_arquivo_a_esvaziar (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  telefone text,
  telefones_extra text[] not null default '{}',
  enderecos text[] not null default '{}',
  so_sem_outra_ficha boolean not null,   -- a deleted record: a duplicate with the same number keeps the bodies
  em_passagem boolean not null default false,
  created_at timestamptz not null default now()
);
comment on table public.lgpd_arquivo_a_esvaziar is
  'Numbers and addresses of erased records still to be removed from webhook_events_log. Server only; a row is deleted when the pass that used it ends.';
create index if not exists lgpd_arquivo_a_esvaziar_org_idx on public.lgpd_arquivo_a_esvaziar (organization_id, em_passagem);
-- Where the pass of each organization stopped.
create table if not exists public.lgpd_arquivo_passagem (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  recebido_ate timestamptz not null default '-infinity',
  id_ate uuid not null default '00000000-0000-0000-0000-000000000000'
);
comment on table public.lgpd_arquivo_passagem is 'Cursor of the pass that empties the raw bodies of erased records. Server only.';
alter table public.lgpd_arquivo_a_esvaziar enable row level security;
alter table public.lgpd_arquivo_passagem enable row level security;
revoke all on public.lgpd_arquivo_a_esvaziar, public.lgpd_arquivo_passagem from public, anon, authenticated;
grant all on public.lgpd_arquivo_a_esvaziar, public.lgpd_arquivo_passagem to service_role;

-- One short write per record. Reads only rows that another erasure trigger on `contacts` does not remove, so the
-- order in which the triggers fire does not matter.
create or replace function public.fn_lgpd_esvaziar_arquivo_de_webhooks() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_extra text[]; v_enderecos text[]; v_volta public.contacts;
begin
  -- A BEFORE DELETE trigger that returns null cancels the delete.
  if tg_op = 'DELETE' then
    v_volta := old;
    -- A company being deleted takes everything.
    if not exists (select 1 from public.organizations o where o.id = old.organization_id) then return v_volta; end if;
  end if;
  select coalesce(array_agg(t.phone_number) filter (where t.phone_number is not null), '{}'),
         coalesce(array_agg(lower(regexp_replace(t.wa_lid, '@.*$', ''))) filter (where t.wa_lid is not null), '{}')
    into v_extra, v_enderecos
    from public.contact_phones t where t.organization_id = old.organization_id and t.contact_id = old.id;
  select coalesce(array_agg(distinct e), '{}') into v_enderecos
    from unnest(v_enderecos || lower(regexp_replace(old.wa_lid, '@.*$', '')) || lower(btrim(old.email))) e
   where length(e) >= 6;
  if old.phone_number is not null or cardinality(v_extra) > 0 or cardinality(v_enderecos) > 0 then
    insert into public.lgpd_arquivo_a_esvaziar (organization_id, telefone, telefones_extra, enderecos, so_sem_outra_ficha)
    values (old.organization_id, old.phone_number, v_extra, v_enderecos, tg_op = 'DELETE');
  end if;
  return v_volta;
end $$;
revoke execute on function public.fn_lgpd_esvaziar_arquivo_de_webhooks() from public, anon, authenticated;
create or replace trigger trg_lgpd_esvaziar_arquivo_de_webhooks after update of is_anonymized on public.contacts
  for each row when (new.is_anonymized and not old.is_anonymized)
  execute function public.fn_lgpd_esvaziar_arquivo_de_webhooks();
-- Deleting the record, without anonymising it first, reaches the archive too. Contact deletion itself belongs to the
-- LGPD package (9815), which does not read this table: there is one eraser of raw bodies.
create or replace trigger trg_lgpd_esvaziar_arquivo_ao_excluir before delete on public.contacts
  for each row execute function public.fn_lgpd_esvaziar_arquivo_de_webhooks();

-- Does a raw body carry one of the keys? Digits may be split by up to three spaces, parentheses, dots or dashes, and a
-- number never matches inside a longer unbroken one. `p_nacionais` (the number without the country code) only matches
-- when it stands alone: after another country code it belongs to someone else.
create or replace function public.fn_lgpd_corpo_cita(p_corpo text, p_numeros jsonb, p_nacionais jsonb, p_emails jsonb, p_outros text[])
returns boolean language plpgsql immutable set search_path = public, pg_temp as $$
declare v_run text; v_partes text[]; v_junto text; v_minusculas text;
begin
  for v_run in select m[1] from regexp_matches(p_corpo, '(\d(?:[ ().-]{0,3}\d)*)', 'g') m loop
    continue when length(v_run) < 6;
    v_partes := regexp_split_to_array(v_run, '[ ().-]+');
    v_junto := array_to_string(v_partes, '');
    if p_numeros ? v_junto or (p_nacionais ? v_junto and position('+' || v_run in p_corpo) = 0) then return true; end if;
    continue when cardinality(v_partes) = 1;
    for i in 1 .. cardinality(v_partes) loop
      v_junto := '';
      for j in i .. cardinality(v_partes) loop
        v_junto := v_junto || v_partes[j];
        exit when length(v_junto) > 20;
        if p_numeros ? v_junto then return true; end if;
      end loop;
    end loop;
  end loop;
  if p_emails = '{}'::jsonb and cardinality(p_outros) = 0 then return false; end if;
  v_minusculas := lower(p_corpo);
  if p_emails <> '{}'::jsonb and exists (
       select 1 from regexp_matches(v_minusculas, '([a-z0-9._%+''-]+@[a-z0-9.-]+\.[a-z]{2,})', 'g') m where p_emails ? m[1])
  then return true; end if;
  -- Addresses whole, through `fn_lgpd_cita`. The other identifiers (BSUID, `number:device`, lid) are words in the body.
  return exists (select 1 from unnest(p_outros) o where case
    when position('@' in o) > 0 then public.fn_lgpd_cita(p_corpo, array[o])
    else position(o in v_minusculas) > 0 and v_minusculas ~
      ('(^|[^[:alnum:]]|\\[nrt])' || regexp_replace(o, '([^[:alnum:]])', '\\\1', 'g') || '($|[^[:alnum:]])')
  end);
end $$;
revoke execute on function public.fn_lgpd_corpo_cita(text, jsonb, jsonb, jsonb, text[]) from public, anon, authenticated;

-- One part of the pass: organization by organization, the bodies in order of arrival, `p_lote` at a time, until
-- `p_ms` is spent. Rows queued while a pass runs wait for the next one. Returns `resta` while something is queued.
create or replace function public.fn_lgpd_esvaziar_arquivo_passo(p_ms integer default 3000, p_lote integer default 500)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_fim timestamptz := clock_timestamp() + make_interval(secs => greatest(p_ms, 100) / 1000.0);
  v_passagem public.lgpd_arquivo_passagem;
  v_org uuid; v_ddi text; v_chaves_de uuid;
  v_numeros jsonb; v_nacionais jsonb; v_emails jsonb; v_outros text[];
  v_vistas integer; v_tocadas integer; v_total integer := 0; v_recebido timestamptz; v_id uuid;
begin
  if not pg_try_advisory_xact_lock(hashtext('fn_lgpd_esvaziar_arquivo_passo')) then
    return jsonb_build_object('esvaziadas', 0, 'resta', false);   -- another run is at it
  end if;
  loop
    select * into v_passagem from public.lgpd_arquivo_passagem order by organization_id limit 1;
    if not found then
      select organization_id into v_org from public.lgpd_arquivo_a_esvaziar order by created_at limit 1;
      exit when v_org is null;
      update public.lgpd_arquivo_a_esvaziar set em_passagem = true where organization_id = v_org;
      -- A deleted duplicate that shares the number with a record still there keeps the other person's bodies.
      delete from public.lgpd_arquivo_a_esvaziar f
       where f.organization_id = v_org and f.em_passagem and f.so_sem_outra_ficha
         -- Two branches so that each one has its index: one lookup per queued number, never a walk over the records.
         and (exists (select 1 from public.contacts c
                       where c.organization_id = f.organization_id and c.is_merged_into is null and not c.is_anonymized
                         and c.phone_number = any (array(select '+' || v from unnest(public.fn_telefone_variantes(f.telefone)) v)))
           or exists (select 1 from public.contacts c
                       where c.organization_id = f.organization_id and c.is_merged_into is not null and not c.is_anonymized
                         and c.phone_number = any (array(select '+' || v from unnest(public.fn_telefone_variantes(f.telefone)) v))));
      insert into public.lgpd_arquivo_passagem (organization_id) values (v_org) returning * into v_passagem;
    end if;
    v_org := v_passagem.organization_id;

    if v_chaves_de is distinct from v_org then
      -- The country code of the company; null when the country is unknown, and then only full numbers match.
      select case coalesce(o.country, 'BR') when 'BR' then '55' when 'PT' then '351' end into v_ddi
        from public.organizations o where o.id = v_org;
      with numeros as materialized (
        select distinct regexp_replace(v, '\D', '', 'g') as n
          from public.lgpd_arquivo_a_esvaziar f, unnest(f.telefones_extra || f.telefone) t, unnest(public.fn_telefone_variantes(t)) v
         where f.organization_id = v_org and f.em_passagem),
      enderecos as materialized (
        select distinct e from public.lgpd_arquivo_a_esvaziar f, unnest(f.enderecos) e
         where f.organization_id = v_org and f.em_passagem)
      select coalesce((select jsonb_object_agg(k, true) from (
                         select n as k from numeros where length(n) >= 8
                         union select e from enderecos where e ~ '^\d+$') a), '{}'),
             coalesce((select jsonb_object_agg(substr(n, length(v_ddi) + 1), true) from numeros
                        where starts_with(n, v_ddi) and length(n) - length(v_ddi) >= 8), '{}'),
             coalesce((select jsonb_object_agg(e, true) from enderecos where e ~ '^[a-z0-9._%+''-]+@[a-z0-9.-]+\.[a-z]{2,}$'), '{}'),
             coalesce((select array_agg(e) from enderecos
                        where e !~ '^\d+$' and e !~ '^[a-z0-9._%+''-]+@[a-z0-9.-]+\.[a-z]{2,}$'), '{}')
        into v_numeros, v_nacionais, v_emails, v_outros;
      v_chaves_de := v_org;
    end if;

    with lote as materialized (
      select w.id, w.received_at, w.raw_body, w.status, w.error_message
        from public.webhook_events_log w
       where w.organization_id = v_org and w.received_at >= v_passagem.recebido_ate
         and (w.received_at, w.id) > (v_passagem.recebido_ate, v_passagem.id_ate)
         and w.archived_at is null and w.raw_body is not null
       order by w.received_at, w.id limit greatest(p_lote, 1)),
    achadas as (
      -- A delivery not processed yet is the only copy of other people's messages: flagged, emptied when it closes.
      select id, coalesce(status = 'received' or (status = 'error' and error_message like 'transitoria:%'), false) as pendente
        from lote
       where v_numeros || v_nacionais || v_emails <> '{}'::jsonb and public.fn_lgpd_corpo_cita(raw_body, v_numeros, v_nacionais, v_emails, v_outros)
          or cardinality(v_outros) > 0 and public.fn_lgpd_corpo_cita(raw_body, v_numeros, v_nacionais, v_emails, v_outros)),
    tocadas as (
      update public.webhook_events_log w
         set esvaziar_ao_fechar = true,
             raw_body       = case when a.pendente then w.raw_body end,
             payload_parsed = case when a.pendente then w.payload_parsed end,
             headers        = case when a.pendente then w.headers end,
             archived_at    = case when a.pendente then w.archived_at else now() end
        from achadas a where w.id = a.id returning 1)
    select (select count(*) from lote), (select count(*) from tocadas),
           (select received_at from lote order by received_at desc, id desc limit 1),
           (select id from lote order by received_at desc, id desc limit 1)
      into v_vistas, v_tocadas, v_recebido, v_id;
    v_total := v_total + v_tocadas;

    if v_vistas < greatest(p_lote, 1) then
      -- The pass reached the end: what it was looking for is not needed any more.
      delete from public.lgpd_arquivo_a_esvaziar where organization_id = v_org and em_passagem;
      delete from public.lgpd_arquivo_passagem where organization_id = v_org;
      v_chaves_de := null;
    else
      update public.lgpd_arquivo_passagem set recebido_ate = v_recebido, id_ate = v_id
       where organization_id = v_org returning * into v_passagem;
    end if;
    exit when clock_timestamp() >= v_fim;
  end loop;
  return jsonb_build_object('esvaziadas', v_total,
    'resta', exists (select 1 from public.lgpd_arquivo_a_esvaziar));
end $$;
revoke execute on function public.fn_lgpd_esvaziar_arquivo_passo(integer, integer) from public, anon, authenticated;
grant execute on function public.fn_lgpd_esvaziar_arquivo_passo(integer, integer) to service_role;

-- A company deleted without the deletion function leaves no raw bodies behind either (there is no foreign key).
create or replace function public.fn_webhook_apagar_com_a_empresa() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from public.webhook_events_log where organization_id = old.id;
  return null;
end $$;
revoke execute on function public.fn_webhook_apagar_com_a_empresa() from public, anon, authenticated;
create or replace trigger trg_webhook_apagar_com_a_empresa after delete on public.organizations
  for each row execute function public.fn_webhook_apagar_com_a_empresa();

create or replace function public.fn_webhook_esvaziar_ao_fechar() returns trigger
language plpgsql set search_path = public as $$
begin
  new.raw_body := null; new.payload_parsed := null; new.headers := null; new.archived_at := coalesce(new.archived_at, now());
  return new;
end $$;
revoke execute on function public.fn_webhook_esvaziar_ao_fechar() from public, anon, authenticated;
create or replace trigger trg_webhook_esvaziar_ao_fechar before update of status on public.webhook_events_log
  for each row when (new.esvaziar_ao_fechar and new.raw_body is not null and new.status in ('processed','dead')
                     or new.esvaziar_ao_fechar and new.status = 'error' and new.error_message not like 'transitoria:%')
  execute function public.fn_webhook_esvaziar_ao_fechar();

-- 3. Connected calendar: busy times stay visible; connection id, provider and last sync only for those the RLS of
--    `calendar_connections` already lets read it (owner, manager, admin) and for the server (no session).
create or replace function public.fn_agenda_ve_dados_da_conexao(p_org uuid, p_owner uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is null or auth.uid() = p_owner
      or public.fn_role_at_least(p_org, 'manager') or public.fn_is_platform_admin()
$$;
revoke execute on function public.fn_agenda_ve_dados_da_conexao(uuid, uuid) from public, anon, authenticated;

create or replace function public.fn_agenda_ocupacao_google_do_dono(p_org uuid, p_owner uuid, p_de timestamptz, p_ate timestamptz)
returns table (starts_at timestamptz, ends_at timestamptz, transparency text, status text, connection_status text,
               connection_id uuid, connection_provider text, connection_last_sync_at timestamptz)
language sql stable security definer set search_path = public as $$
  select e.starts_at, e.ends_at, e.transparency, e.status, c.status,
         case when v.ve then c.id end, case when v.ve then c.provider end, case when v.ve then c.last_sync_at end
    from public.calendar_selected_external_events e
    join public.calendar_connections c on c.organization_id = e.organization_id and c.id = e.connection_id
    cross join (select public.fn_agenda_ve_dados_da_conexao(p_org, p_owner) as ve offset 0) v  -- offset 0: once, not per row
   where (auth.uid() is null or p_org in (select public.fn_user_org_ids()) or public.fn_is_platform_admin())
     and e.organization_id = p_org and c.user_id = p_owner
     and e.starts_at < p_ate and e.ends_at > p_de;
$$;

-- `fn_agenda_conexoes_google_do_dono` hands out the same last sync since 0260: the caller only asks
-- "was it ever read?", and a fixed instant answers that to a colleague without saying when.
create or replace function public.fn_agenda_conexoes_google_do_dono(p_org uuid, p_owner uuid)
returns table (status text, last_sync_at timestamptz)
language sql stable security definer set search_path = public as $$
  select c.status,
         case when public.fn_agenda_ve_dados_da_conexao(p_org, p_owner) then c.last_sync_at
              when c.last_sync_at is not null then timestamptz '1970-01-01 00:00:00+00' end
    from public.calendar_connections c
   where (auth.uid() is null or p_org in (select public.fn_user_org_ids()) or public.fn_is_platform_admin())
     and c.organization_id = p_org and c.user_id = p_owner;
$$;

-- The same data leaked sideways: any member read the event mirror, with `connection_id` and
-- `external_calendar_id` (on Google, the account e-mail). No route reads it with the session.
-- The rule becomes that of `calendar_connection_calendars`: the RLS of `calendar_connections` decides.
drop policy if exists calendar_external_events_select on public.calendar_external_events;
create policy calendar_external_events_select on public.calendar_external_events for select to authenticated using (
  (select public.fn_is_platform_admin())
  or (organization_id in (select public.fn_user_org_ids())
      and connection_id in (select c.id from public.calendar_connections c)));
