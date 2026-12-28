-- 9850 - stored responses and sent copies are read and written only by the server
-- manifest: **A member could read message text of contacts hidden from them, in three internal tables.** The stored responses of repeated requests and the copies of what the automation sent are now read and written only by the server, and with "Hide other sellers' contacts" on, a restricted seller no longer reads or searches transcripts of hidden contacts in the knowledge base. Deleting a conversation also removes its transcript chunks, and the history import table is now read only by the server. Screens do not change. While updating, a request repeated with the same key in the seconds before the new version is up can create twice.

-- Stored responses of creation routes (idempotency_keys) and the text of what the engine sent (outbound_copies)
-- carry contact data, and any member of the company read and changed them. Both become server-only: no policy and
-- no privilege for a session or for anon. The server writes them with the service key or the direct connection.
-- One literal line per rule: the self-host kit reads the last statement written for each name, not the loop below.
drop policy if exists idempotency_tenant on public.idempotency_keys;
drop policy if exists idempotency_platform_creation_server_only on public.idempotency_keys;
drop policy if exists mfa_session_proven on public.idempotency_keys;
drop policy if exists papel_minimo_delete on public.idempotency_keys;
drop policy if exists papel_minimo_insert on public.idempotency_keys;
drop policy if exists papel_minimo_update on public.idempotency_keys;
drop policy if exists support_write_delete on public.idempotency_keys;
drop policy if exists support_write_insert on public.idempotency_keys;
drop policy if exists support_write_update on public.idempotency_keys;
drop policy if exists tenant_isolation_outbound_copies_all on public.outbound_copies;
drop policy if exists mfa_session_proven on public.outbound_copies;
drop policy if exists papel_minimo_delete on public.outbound_copies;
drop policy if exists papel_minimo_insert on public.outbound_copies;
drop policy if exists papel_minimo_update on public.outbound_copies;
drop policy if exists support_write_delete on public.outbound_copies;
drop policy if exists support_write_insert on public.outbound_copies;
drop policy if exists support_write_update on public.outbound_copies;
-- Whatever a company added by hand goes too.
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
-- The policy below asks which conversations exist through this function: a subquery on the table would pull the
-- conversations rules, and their per-row role check, into every read of the knowledge base.
create or replace function private.fn_conversas_existentes_das_restritas() returns setof text
language sql stable security definer set search_path = '' as $$
  select c.id::text from public.conversations c where c.organization_id in (select o from private.fn_orgs_restritas() o)
$$;
revoke all on function private.fn_conversas_existentes_das_restritas() from public, anon;
grant execute on function private.fn_conversas_existentes_das_restritas() to authenticated, service_role;
-- A transcript chunk follows its conversation; documents, FAQ, catalog and sites stay visible. A restricted
-- seller reads a transcript only while its conversation exists and they may see the customer's record.
drop policy if exists ai_chunks_hidden_contact on public.ai_chunks;
create policy ai_chunks_hidden_contact on public.ai_chunks as restrictive for select to authenticated
  using (coalesce(metadata->>'conversation_id', '') not in (select e::text from private.fn_conversas_escondidas() e)
         and (coalesce(metadata->>'conversation_id', '') = ''
              or organization_id not in (select o from private.fn_orgs_restritas() o)
              or metadata->>'conversation_id' in (select e from private.fn_conversas_existentes_das_restritas() e)));
-- A deleted conversation takes its transcript with it. Per statement: clearing data deletes thousands at once.
create index if not exists ai_chunks_conversation_idx on public.ai_chunks (organization_id, (metadata->>'conversation_id'))
  where (metadata->>'conversation_id') is not null;
create or replace function private.fn_apagar_trechos_das_conversas() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.ai_chunks c using apagadas a
   where c.organization_id = a.organization_id and c.metadata->>'conversation_id' = a.id::text;
  return null;
end $$;
revoke all on function private.fn_apagar_trechos_das_conversas() from public, anon, authenticated, service_role;
drop trigger if exists ai_chunks_saem_com_a_conversa on public.conversations;
create trigger ai_chunks_saem_com_a_conversa after delete on public.conversations
  referencing old table as apagadas for each statement execute function private.fn_apagar_trechos_das_conversas();
-- The history import cursor holds contact ids and phone numbers, and only the server reads the table.
drop policy if exists mfa_session_proven on public.importacoes_de_historico;
revoke select on public.importacoes_de_historico from authenticated;
-- Text the AI distils from conversations (improvement proposals and company memory) may quote a hidden client:
-- with the option on, a restricted seller reads none of it. Nothing changes for anyone else.
drop policy if exists ai_learned_text_restricted on public.flywheel_distiller_proposals;
create policy ai_learned_text_restricted on public.flywheel_distiller_proposals as restrictive for select to authenticated
  using (organization_id not in (select o from private.fn_orgs_restritas() o));
drop policy if exists ai_learned_text_restricted on public.org_memory_versions;
create policy ai_learned_text_restricted on public.org_memory_versions as restrictive for select to authenticated
  using (organization_id not in (select o from private.fn_orgs_restritas() o));
drop policy if exists ai_learned_text_restricted on public.org_memory_entries;
create policy ai_learned_text_restricted on public.org_memory_entries as restrictive for select to authenticated
  using (organization_id not in (select o from private.fn_orgs_restritas() o));
-- The two searches run as definer and would skip the policy.
create or replace function public.retrieve_top_k_chunks(
  p_organization_id uuid,
  p_kb_version_id uuid,
  p_embedding public.vector,
  p_k integer default 5,
  p_threshold real default 0.40
) returns table (
  chunk_id uuid,
  knowledge_source_id uuid,
  content text,
  similarity real,
  metadata jsonb
)
  language plpgsql stable security definer
  set search_path to 'public'
as $$
begin
  if auth.uid() is not null
     and not public.fn_role_at_least(p_organization_id, 'viewer') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'retrieve_top_k_chunks: caller must be an active member of the organization';
  end if;

  return query
  select
    c.id as chunk_id,
    c.knowledge_source_id,
    c.content,
    (1 - (c.embedding <=> p_embedding))::real as similarity,
    c.metadata
  from public.ai_chunks c
  where c.organization_id = p_organization_id
    and c.kb_version_id   = p_kb_version_id
    -- 9850: not a transcript of a hidden contact's conversation. A server caller has none hidden.
    and coalesce(c.metadata->>'conversation_id', '') not in (select e::text from private.fn_conversas_escondidas() e)
    and (coalesce(c.metadata->>'conversation_id', '') = ''
         or p_organization_id not in (select o from private.fn_orgs_restritas() o)
         or exists (select 1 from public.conversations v
                     where v.organization_id = c.organization_id
                       and v.id = case when c.metadata->>'conversation_id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                                   then (c.metadata->>'conversation_id')::uuid end))
    and (1 - (c.embedding <=> p_embedding)) >= p_threshold
  order by c.embedding <=> p_embedding asc
  limit greatest(p_k, 0);
end $$;
create or replace function public.fn_buscar_trechos_das_fontes(
  p_organization_id uuid,
  p_source_ids uuid[],
  p_embedding public.vector,
  p_k integer default 5,
  p_threshold real default 0.40,
  p_embedding_model text default null
) returns table(
  chunk_id uuid,
  knowledge_source_id uuid,
  source_name text,
  content text,
  similarity real,
  metadata jsonb
)
  language plpgsql stable security definer
  set search_path to 'public'
as $$
begin
  if auth.uid() is not null
     and not public.fn_role_at_least(p_organization_id, 'viewer') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'fn_buscar_trechos_das_fontes: caller must be an active member of the organization';
  end if;

  return query
  select
    c.id as chunk_id,
    c.knowledge_source_id,
    s.name as source_name,
    c.content,
    (1 - (c.embedding <=> p_embedding))::real as similarity,
    c.metadata
  from public.ai_chunks c
  join public.ai_knowledge_sources s
    on s.id = c.knowledge_source_id
   and s.organization_id = c.organization_id
  join public.ai_knowledge_versions v
    on v.id = c.kb_version_id
  where c.organization_id = p_organization_id
    and s.id = any(p_source_ids)
    -- 9850: not a transcript of a hidden contact's conversation. A server caller has none hidden.
    and coalesce(c.metadata->>'conversation_id', '') not in (select e::text from private.fn_conversas_escondidas() e)
    and (coalesce(c.metadata->>'conversation_id', '') = ''
         or p_organization_id not in (select o from private.fn_orgs_restritas() o)
         or exists (select 1 from public.conversations v
                     where v.organization_id = c.organization_id
                       and v.id = case when c.metadata->>'conversation_id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                                   then (c.metadata->>'conversation_id')::uuid end))
    and s.is_active
    and s.status = 'ready'
    and c.kb_version_id = s.active_kb_version_id
    and (
      p_embedding_model is null
      or v.embedding_model is null
      or v.embedding_model = p_embedding_model
    )
    and (1 - (c.embedding <=> p_embedding)) >= p_threshold
  order by c.embedding <=> p_embedding asc
  limit greatest(p_k, 0);
end $$;
