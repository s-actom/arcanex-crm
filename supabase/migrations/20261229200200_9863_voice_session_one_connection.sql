-- manifest: A voice session belongs to one connection and only the server writes it; a stopped connection may have no session id, so disconnecting works.
do $x$
begin
alter table public.channel_sessions
  drop constraint if exists channel_sessions_provider_ref_check;

alter table public.channel_sessions
  add constraint channel_sessions_provider_ref_check check (
    (provider = 'waha'       and waha_session_name    is not null) or
    (provider = 'meta_cloud' and meta_phone_number_id is not null) or
    -- 'zernio_social' (migration 0368) endereça pelo MESMO `zernio_account_id`:
    -- é o mesmo intermediário, com outra superfície de canal.
    (provider in ('zernio', 'zernio_social') and zernio_account_id is not null) or
    -- A stopped voice connection may have no session id (migration 9863).
    (provider = 'wacalls'    and (wacalls_session_id is not null or status = 'STOPPED')) or
    (provider = 'datafy'     and datafy_phone_number_id is not null) or
    -- Bot do Telegram (migration 9342): endereça pelo id do robô.
    (provider = 'telegram'   and telegram_bot_id      is not null) or
    -- SMS (migration 9732): endereça pelo id do número no fornecedor.
    (provider = 'twilio'     and twilio_phone_number_sid is not null) or
    -- Chat no site (9471): endereça pela chave pública do widget.
    (provider = 'webchat'    and webchat_public_key   is not null)
  );
end
$x$;

-- ---- a voice session belongs to one connection (migration 9863) ----
-- The voice session columns are written by the server only, and a live session id is unique.
-- This is a trigger of its own, so that no earlier definition of another one replaces it on a re-apply.
create or replace function public.fn_channel_sessions_voice_session_is_server_only()
returns trigger language plpgsql set search_path = public, pg_temp as $fn$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.wacalls_session_id is not null or new.wacalls_jid is not null or new.wacalls_paired_at is not null then
      raise exception 'voice_session_is_server_only' using errcode = '42501';
    end if;
  elsif (new.wacalls_session_id, new.wacalls_jid, new.wacalls_paired_at)
          is distinct from (old.wacalls_session_id, old.wacalls_jid, old.wacalls_paired_at)
     or (old.wacalls_session_id is not null
         and (new.organization_id, new.provider) is distinct from (old.organization_id, old.provider)) then
    raise exception 'voice_session_is_server_only' using errcode = '42501';
  end if;
  return new;
end
$fn$;
revoke execute on function public.fn_channel_sessions_voice_session_is_server_only() from public, anon, authenticated;

-- ---- a voice session belongs to one connection: rules and data (migration 9863) ----
create or replace trigger trg_channel_sessions_voice_session_is_server_only
  before insert or update on public.channel_sessions
  for each row execute function public.fn_channel_sessions_voice_session_is_server_only();

-- A session id held by more than one live voice connection is unlinked from all of them, and they stop. No row is
-- deleted. An organization keeps one of its own to pair again and the others are archived. A stopped voice
-- connection may have no id; pairing again writes one.
do $voice$
begin
  if to_regclass('public.channel_sessions_wacalls_session_id_active_unique') is not null then
    return;
  end if;
  lock table public.channel_sessions in share row exclusive mode;

  with repeated as (
    select s.id, row_number() over (partition by s.organization_id order by s.created_at, s.id) as place
      from (select c.id, c.organization_id, c.created_at, count(*) over (partition by c.wacalls_session_id) as holders
              from public.channel_sessions c
             where c.archived_at is null and c.provider = 'wacalls' and c.wacalls_session_id is not null) s
     where s.holders > 1
  ), unlinked as (
    update public.channel_sessions c
       set wacalls_session_id = null,
           wacalls_jid = null,
           wacalls_paired_at = null,
           status = 'STOPPED',
           status_reason = 'voice_session_repeated',
           last_status_change_at = now(),
           archived_at = case when r.place > 1 then now() end
      from repeated r
     where c.id = r.id
    returning c.id, c.organization_id, c.archived_at
  ), noticed as (
    insert into public.agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
    select x.organization_id, 'channel_number_alert', 'warn', w.title, w.body, 'channel_session', x.id
      from unlinked x
      join public.organizations o on o.id = x.organization_id
      join (values
      ('en', 'Voice connection turned off',
       'The voice connection was turned off for safety. Pair it again in Connections.'),
      ('pt', 'Conexão de voz desligada',
       'A conexão de voz foi desligada por segurança. Faça o pareamento novamente em Conexões.'),
      ('es', 'Conexión de voz desactivada',
       'La conexión de voz se desactivó por seguridad. Vuelve a vincularla en Conexiones.'),
      ('pt-PT', 'Ligação de voz desligada',
       'A ligação de voz foi desligada por segurança. Volte a emparelhar em Ligações.'),
      ('fr', 'Connexion vocale désactivée',
       'La connexion vocale a été désactivée par sécurité. Associez-la de nouveau dans Connexions.'),
      ('uk', 'Голосове з''єднання вимкнено',
       'З міркувань безпеки голосове з''єднання вимкнено. Підключіть його знову в розділі «Підключення».'),
      ('tr', 'Sesli bağlantı kapatıldı',
       'Sesli bağlantı güvenlik nedeniyle kapatıldı. Bağlantılar bölümünden yeniden eşleştirin.'),
      ('zh', '语音连接已关闭',
       '出于安全原因，语音连接已关闭。请在“连接”中重新配对。'),
      ('nl', 'Spraakverbinding uitgeschakeld',
       'De spraakverbinding is om veiligheidsredenen uitgeschakeld. Koppel opnieuw via Verbindingen.')) as w(lang, title, body)
        on w.lang = case when o.locale = 'pt-PT' then o.locale
                   when split_part(o.locale, '-', 1) in ('pt', 'es', 'fr', 'tr', 'uk', 'zh', 'nl')
                        then split_part(o.locale, '-', 1) else 'en' end
     where x.archived_at is null
    on conflict do nothing
  )
  insert into public.api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
  select organization_id, 'voice.session_unlinked', 'channel_session', id, true, '{"migration": "9863"}'::jsonb
    from unlinked;

  create unique index channel_sessions_wacalls_session_id_active_unique
    on public.channel_sessions (wacalls_session_id)
    where archived_at is null and provider = 'wacalls' and wacalls_session_id is not null;
end
$voice$;
