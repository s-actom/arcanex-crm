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

create or replace function public.fn_lgpd_esvaziar_arquivo_de_webhooks() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_regex text; v_literais text[]; v_volta public.contacts;
begin
  -- A BEFORE DELETE trigger that returns null cancels the delete.
  if tg_op = 'DELETE' then
    v_volta := old;
    -- A company being deleted takes everything; a duplicate that shares the number keeps the other person's bodies.
    if not exists (select 1 from public.organizations o where o.id = old.organization_id)
       or exists (select 1 from public.contacts c
                   where c.organization_id = old.organization_id and c.id <> old.id
                     and public.fn_telefone_variantes(c.phone_number) && public.fn_telefone_variantes(old.phone_number)) then
      return v_volta;
    end if;
  end if;
  -- Spaces, parentheses, dots and dashes between the digits are the same number.
  select string_agg(distinct regexp_replace(v, '(\d)(?=\d)', '\1[ ().-]{0,3}', 'g'), '|') into v_regex
    from (select unnest(public.fn_telefone_variantes(old.phone_number)) v
          union all
          select unnest(public.fn_telefone_variantes(t.phone_number)) from public.contact_phones t
           where t.organization_id = old.organization_id and t.contact_id = old.id) x
   where length(v) >= 8;
  select array_agg(distinct '%' || replace(replace(replace(l, '\', '\\'), '%', '\%'), '_', '\_') || '%') into v_literais
    from (select lower(regexp_replace(old.wa_lid, '@.*$', '')) l
          union all select lower(btrim(old.email))
          union all select lower(regexp_replace(t.wa_lid, '@.*$', '')) from public.contact_phones t
                     where t.organization_id = old.organization_id and t.contact_id = old.id) y
   where length(l) >= 6;
  if v_regex is null and v_literais is null then return v_volta; end if;

  update public.webhook_events_log w
     set esvaziar_ao_fechar = true,
         raw_body       = case when p.pendente then w.raw_body end,
         payload_parsed = case when p.pendente then w.payload_parsed end,
         headers        = case when p.pendente then w.headers end,
         archived_at    = case when p.pendente then w.archived_at else now() end
    from (select id, status = 'received' or (status = 'error' and error_message like 'transitoria:%') as pendente
            from public.webhook_events_log
           where organization_id = old.organization_id and archived_at is null and raw_body is not null
             and (raw_body ~ ('(^|[^0-9])(' || v_regex || ')([^0-9]|$)') or lower(raw_body) like any (v_literais))) p
   where w.id = p.id;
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
