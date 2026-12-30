-- manifest: The attachment of an internal note is a path inside the folder of its organization; a stored path outside it is cleared, with a notice and an audit row.
-- ---- a note attachment lives in the folder of its organization (migration 9862) ----
-- The rule is the one of `isMediaPathInOrganization`. A stored path outside it is cleared: the note stays, the
-- organization gets a notice and an audit row. No file is deleted.
do $note$
declare
  -- True for a path that is inside the folder of the row's organization.
  v_rule constant text := $rule$
    split_part(media_storage_path, '/', 1) = organization_id::text
    and strpos(media_storage_path, '/') > 0
    and media_storage_path !~ '[%\\?#\u0001-\u001F\u007F-\u009F]'
    and media_storage_path !~ '(^|/)\.{0,2}(/|$)'
    and right(media_storage_path, 1) <> ' '
  $rule$;
begin
  -- `not valid` first: new writes are checked from here on, even if the cleaning below does not finish.
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname = 'conversation_notes_media_in_own_folder'
                    and conrelid = 'public.conversation_notes'::regclass) then
    execute format('alter table public.conversation_notes add constraint conversation_notes_media_in_own_folder '
      'check (media_storage_path is null or (%s)) not valid', v_rule);
  end if;
end
$note$;

do $note$
begin
  if exists (select 1 from pg_catalog.pg_constraint
              where conname = 'conversation_notes_media_in_own_folder'
                and conrelid = 'public.conversation_notes'::regclass and convalidated) then
    return;
  end if;
  lock table public.conversation_notes in share row exclusive mode;

  with cleared as (
    update public.conversation_notes
       set media_storage_path = null, media_mime = null, media_size_bytes = null
     where media_storage_path is not null
       and not (
         split_part(media_storage_path, '/', 1) = organization_id::text
         and strpos(media_storage_path, '/') > 0
         and media_storage_path !~ '[%\\?#\u0001-\u001F\u007F-\u009F]'
         and media_storage_path !~ '(^|/)\.{0,2}(/|$)'
         and right(media_storage_path, 1) <> ' ')
    returning id, organization_id, conversation_id
  ), noticed as (
    insert into public.agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
    select distinct x.organization_id, 'other', 'warn', w.title, w.body, 'conversation', x.conversation_id
      from cleared x
      join public.organizations o on o.id = x.organization_id
      join (values
      ('en', 'Note attachment removed',
       'The attachment of an internal note in this conversation was removed for safety. The note is still there; upload the file again if needed.'),
      ('pt', 'Anexo de nota removido',
       'O anexo de uma nota interna desta conversa foi removido por segurança. A nota continua lá; envie o arquivo novamente se precisar.'),
      ('es', 'Adjunto de nota eliminado',
       'El adjunto de una nota interna de esta conversación se eliminó por seguridad. La nota sigue ahí; vuelve a subir el archivo si lo necesitas.'),
      ('pt-PT', 'Anexo de nota removido',
       'O anexo de uma nota interna desta conversa foi removido por segurança. A nota continua lá; volte a enviar o ficheiro se precisar.'),
      ('fr', 'Pièce jointe de note supprimée',
       'La pièce jointe d''une note interne de cette conversation a été supprimée par sécurité. La note est toujours là ; renvoyez le fichier si nécessaire.'),
      ('uk', 'Вкладення нотатки видалено',
       'З міркувань безпеки вкладення внутрішньої нотатки в цій розмові видалено. Сама нотатка залишилася; за потреби завантажте файл ще раз.'),
      ('tr', 'Not eki kaldırıldı',
       'Bu konuşmadaki bir iç notun eki güvenlik nedeniyle kaldırıldı. Not duruyor; gerekirse dosyayı yeniden yükleyin.'),
      ('zh', '备注附件已移除',
       '出于安全原因，此对话中一条内部备注的附件已被移除。备注仍然保留；如有需要，请重新上传文件。'),
      ('nl', 'Bijlage van notitie verwijderd',
       'De bijlage van een interne notitie in dit gesprek is om veiligheidsredenen verwijderd. De notitie blijft staan; upload het bestand zo nodig opnieuw.')) as w(lang, title, body)
        on w.lang = case when o.locale = 'pt-PT' then o.locale
                   when split_part(o.locale, '-', 1) in ('pt', 'es', 'fr', 'tr', 'uk', 'zh', 'nl')
                        then split_part(o.locale, '-', 1) else 'en' end
    on conflict do nothing
  )
  insert into public.api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
  select organization_id, 'conversation_note.attachment_removed', 'conversation_note', id, true,
         '{"migration": "9862"}'::jsonb
    from cleared;

  alter table public.conversation_notes validate constraint conversation_notes_media_in_own_folder;
end
$note$;
