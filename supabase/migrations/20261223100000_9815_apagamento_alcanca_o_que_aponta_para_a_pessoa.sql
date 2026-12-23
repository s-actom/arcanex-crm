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

-- Does this text cite the person? `p_agulhas` are lower-case ids, phone digits and e-mail.
create or replace function public.fn_lgpd_cita(p_texto text, p_agulhas text[])
returns boolean language sql immutable set search_path = public, pg_temp as $$
  select p_texto is not null and exists (
    select 1 from unnest(p_agulhas) a where position(a in lower(p_texto)) > 0)
$$;

-- Drops only the strings that cite the person; the rest of the document stays.
create or replace function public.fn_lgpd_sem_identificadores(p jsonb, p_agulhas text[])
returns jsonb language sql immutable set search_path = public, pg_temp as $$
  select case jsonb_typeof(p)
    when 'object' then coalesce((
      select jsonb_object_agg(e.key, public.fn_lgpd_sem_identificadores(e.value, p_agulhas))
        from jsonb_each(p) e), '{}'::jsonb)
    when 'array' then coalesce((
      select jsonb_agg(public.fn_lgpd_sem_identificadores(e.value, p_agulhas))
        from jsonb_array_elements(p) e), '[]'::jsonb)
    when 'string' then case when public.fn_lgpd_cita(p #>> '{}', p_agulhas) then 'null'::jsonb else p end
    else p
  end
$$;

-- Work that is too slow for the transaction that erases: everything found by an id
-- cited inside JSON or free text. A row holds the needles until it is done, then goes.
create table if not exists public.lgpd_apagamentos_pendentes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contact_id uuid,
  ids uuid[] not null default '{}',
  telefones text[] not null default '{}',
  email text,
  nome text,
  limpar_auditoria boolean not null default false,
  antigo boolean not null default false,
  status text not null default 'pendente' check (status in ('pendente','falhado')),
  attempts int not null default 0,
  last_error text,
  next_attempt_at timestamptz not null default now(),
  -- Where the batched half resumes, so that a long record is worked in passes.
  etapa int not null default 1,
  cursor_id uuid,
  -- Set by a direct redaction: the record must be gone at COMMIT.
  exige_exclusao boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists lgpd_apagamentos_pendentes_prontos_idx
  on public.lgpd_apagamentos_pendentes (next_attempt_at) where status = 'pendente';
-- One item per person: a second erasure revives it, given up or not.
create unique index if not exists lgpd_apagamentos_pendentes_ficha_uk
  on public.lgpd_apagamentos_pendentes (organization_id, contact_id) where contact_id is not null;
alter table public.lgpd_apagamentos_pendentes enable row level security;
revoke all on public.lgpd_apagamentos_pendentes from anon, authenticated;
grant select, insert, update, delete on public.lgpd_apagamentos_pendentes to service_role;

-- Records the person's identifiers while they are still there.
create or replace function public.fn_lgpd_enfileirar(
  p_org uuid, p_contato uuid, p_nome text, p_telefone text, p_email text,
  p_auditoria boolean, p_antigo boolean default false
) returns uuid
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_ids uuid[];
  v_tels text[];
  v_item uuid;
begin
  select coalesce(array_agg(distinct d), '{}') into v_tels
    from (
      select regexp_replace(t, '\D', '', 'g') as d
        from (
          select unnest(public.fn_telefone_variantes(p_telefone)) as t where p_telefone is not null
          union all
          select unnest(public.fn_telefone_variantes(cp.phone_number))
            from contact_phones cp where cp.organization_id = p_org and cp.contact_id = p_contato
        ) x
    ) y
   where length(d) >= 8;

  with conversas as (
    select id from conversations where organization_id = p_org and contact_id = p_contato
  ), negocios as (
    -- A deal only linked through crm_lead_links that has ANOTHER owner is not theirs.
    select l.id from crm_leads l
     where l.organization_id = p_org
       and (l.contact_id = p_contato
            or (l.contact_id is null and exists (
                  select 1 from crm_lead_links k
                   where k.organization_id = p_org and k.lead_id = l.id
                     and k.target_kind = 'contact' and k.target_id = p_contato)))
  ), chamadas as (
    select c.id from voice_calls c
     where c.organization_id = p_org
       and (c.contact_id = p_contato
            or (c.contact_id is null
                and (c.lead_id in (select id from negocios)
                     or (c.lead_id is null
                         and regexp_replace(c.peer_phone, '\D', '', 'g') = any (v_tels)
                         -- a number another live record also holds is not only theirs
                         and not exists (
                           select 1 from contacts o
                            where o.organization_id = p_org and o.id <> p_contato and not o.is_anonymized
                              and regexp_replace(o.phone_number, '\D', '', 'g')
                                  = regexp_replace(c.peer_phone, '\D', '', 'g'))
                         and not exists (
                           select 1 from contact_phones op join contacts o
                                  on o.organization_id = op.organization_id and o.id = op.contact_id
                            where op.organization_id = p_org and op.contact_id <> p_contato and not o.is_anonymized
                              and regexp_replace(op.phone_number, '\D', '', 'g')
                                  = regexp_replace(c.peer_phone, '\D', '', 'g'))))))
  )
  select array[p_contato]
      || array(select id from conversas)
      || array(select id from negocios)
      || array(select id from chamadas)
      || array(select id from agent_cases
                where organization_id = p_org
                  and (conversation_id in (select id from conversas) or lead_id in (select id from negocios)))
      || array(select id from calendar_appointments
                where organization_id = p_org
                  and (contact_id = p_contato or conversation_id in (select id from conversas)))
    into v_ids;

  insert into lgpd_apagamentos_pendentes
    (organization_id, contact_id, ids, telefones, email, nome, limpar_auditoria, antigo)
  values (p_org, p_contato, v_ids, v_tels, nullif(lower(btrim(p_email)), ''), nullif(btrim(p_nome), ''),
          p_auditoria, p_antigo)
  on conflict (organization_id, contact_id) where contact_id is not null do update set
    ids = array(select distinct unnest(lgpd_apagamentos_pendentes.ids || excluded.ids)),
    telefones = array(select distinct unnest(lgpd_apagamentos_pendentes.telefones || excluded.telefones)),
    email = coalesce(lgpd_apagamentos_pendentes.email, excluded.email),
    nome = coalesce(lgpd_apagamentos_pendentes.nome, excluded.nome),
    limpar_auditoria = lgpd_apagamentos_pendentes.limpar_auditoria or excluded.limpar_auditoria,
    antigo = lgpd_apagamentos_pendentes.antigo and excluded.antigo,
    status = 'pendente', attempts = 0, last_error = null, next_attempt_at = now(),
    etapa = 1, cursor_id = null
  returning id into v_item;
  return v_item;
end;
$$;
revoke all on function public.fn_lgpd_enfileirar(uuid, uuid, text, text, text, boolean, boolean)
  from public, anon, authenticated, service_role;

-- Signed links stop with the files: the result keeps a marker, not the object.
-- Erasing a person takes every export of theirs in any state, including the two
-- paths the worker writes to, which a failed run may never have recorded.
create or replace function public.fn_lgpd_enfileirar_exportacoes(
  p_org uuid, p_contato uuid, p_vencidas_antes_de timestamptz default null
) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n int;
begin
  with alvo as (
    select id, result from lgpd_requests
     where organization_id = p_org and request_type = 'data_request'
       and not coalesce(result, '{}'::jsonb) ? 'ficheiros_apagados_em'
       and case when p_vencidas_antes_de is null
                then contact_id = p_contato and (result is not null or attempts > 0)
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
revoke all on function public.fn_lgpd_enfileirar_exportacoes(uuid, uuid, timestamptz)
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
create or replace function public.fn_lgpd_sem_negocios(p_negocios jsonb, p_ids text[])
returns jsonb language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(p_negocios) e
   where not (e ->> 'id' = any (p_ids));
$$;

-- What is linked to the person by a column: cheap enough for the erasing transaction.
create or replace function public.fn_lgpd_redigir_ligados(p_item uuid, p_rotulo text)
returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  c_marca constant text := '(anonimizado)';
  p_org uuid;
  p_contato uuid;
  p_ids uuid[];
  v_conversas uuid[];
  v_negocios uuid[];
  v_chamadas uuid[];
  v_casos uuid[];
  v_compromissos uuid[];
  v_mensagens uuid[];
  v_tels text[];
  v_email text;
  v_pessoais text[];  -- only for strings INSIDE rows already linked to the person
  v_person uuid;
begin
  select organization_id, contact_id, ids, telefones, email,
         telefones || array_remove(array[email, lower(nome)], null)
    into p_org, p_contato, p_ids, v_tels, v_email, v_pessoais
    from lgpd_apagamentos_pendentes where id = p_item;
  if p_org is null then return; end if;

  select coalesce(array_agg(id), '{}') into v_conversas
    from conversations where organization_id = p_org and id = any (p_ids);
  select coalesce(array_agg(id), '{}') into v_negocios
    from crm_leads where organization_id = p_org and id = any (p_ids);
  select coalesce(array_agg(id), '{}') into v_chamadas
    from voice_calls where organization_id = p_org and id = any (p_ids);
  select coalesce(array_agg(id), '{}') into v_casos
    from agent_cases where organization_id = p_org and id = any (p_ids);
  select coalesce(array_agg(id), '{}') into v_compromissos
    from calendar_appointments where organization_id = p_org and id = any (p_ids);
  select coalesce(array_agg(id), '{}') into v_mensagens
    from messages where organization_id = p_org and conversation_id = any (v_conversas);

  update crm_leads set
    title = p_rotulo,
    description = null,
    custom_fields = '{}'::jsonb,
    source_metadata = '{}'::jsonb,
    tags = '{}'::text[],
    external_id = null,
    lost_reason = case when lost_reason is null then null else c_marca end,
    won_reason = null,
    nao_comercial_motivo = case when nao_comercial_motivo is null then null else c_marca end
  where organization_id = p_org and id = any (v_negocios);

  update crm_lead_activities set
    payload = '{}'::jsonb, metadata = '{}'::jsonb, reason = null,
    -- An AI activity must keep the ids that prove it (ai_needs_evidence).
    evidence = case when evidence is null then null else jsonb_strip_nulls(jsonb_build_object(
      'run_ids', evidence -> 'run_ids', 'trace_ids', evidence -> 'trace_ids',
      'llm_call_ids', evidence -> 'llm_call_ids')) end
  where organization_id = p_org and (contact_id = p_contato or lead_id = any (v_negocios));
  update crm_lead_links set metadata = '{}'::jsonb
  where organization_id = p_org and lead_id = any (v_negocios);
  update crm_lead_reactivations set draft = null
  where organization_id = p_org and lead_id = any (v_negocios);
  -- The score is derived from what the person wrote; it cannot exist without its reason.
  update crm_lead_scores set ai_probability = null, ai_probability_band = null,
    ai_probability_reason = null, ai_probability_evidence = '{}'::jsonb
  where organization_id = p_org and lead_id = any (v_negocios);
  update lead_field_proposals set
    trecho = p_rotulo, valor_proposto = null, valor_anterior = null, motivo_recusa = null
  where organization_id = p_org
    and (lead_id = any (v_negocios) or conversation_id = any (v_conversas));
  update lead_state_transitions set reason = null
  where organization_id = p_org and contact_id = p_contato;
  update recurring_entries set name = p_rotulo
  where organization_id = p_org and crm_lead_id = any (v_negocios);
  update vendas_registradas set observacao = null, tags = '{}'::text[]
  where organization_id = p_org and (contact_id = p_contato or lead_id = any (v_negocios));

  -- Proposals: amounts and dates stay; the PDF is queued before its path goes.
  insert into storage_redaction_queue (organization_id, bucket, object_path)
  select p_org, 'propostas', pdf_path from crm_proposals
   where organization_id = p_org
     and (contact_id = p_contato or lead_id = any (v_negocios) or conversation_id = any (v_conversas)
          or message_id = any (v_mensagens))
     and pdf_path like p_org::text || '/%'
  on conflict (bucket, object_path) do nothing;
  update crm_proposals set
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
    and (contact_id = p_contato or lead_id = any (v_negocios) or conversation_id = any (v_conversas)
         or message_id = any (v_mensagens));

  -- Tasks: of the person, or of a deal of the person (title is free text).
  update crm_tasks set
    title = 'Tarefa anonimizada', description = null
  where organization_id = p_org
    and (contact_id = p_contato or lead_id = any (v_negocios));

  update conversations set
    metadata = '{}'::jsonb, tags = '{}'::text[], last_message_preview = null,
    last_handoff_reason = null, provider_conversation_id = null, active_intent = null
  where organization_id = p_org and id = any (v_conversas);
  update channel_session_groups set subject = null
  where organization_id = p_org and (contact_id = p_contato or conversation_id = any (v_conversas));
  update messages set error_message = null
  where organization_id = p_org and (contact_id = p_contato or conversation_id = any (v_conversas))
    and error_message is not null;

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
  where organization_id = p_org and id = any (v_compromissos);
  update calendar_appointment_outlook set conflict_details = null, last_error = null
  where organization_id = p_org and appointment_id = any (v_compromissos);

  -- What the AI read, wrote and traced.
  update ai_agent_runs set input_text = null, output_text = null, error_message = null
  where organization_id = p_org
    and (contact_id = p_contato or conversation_id = any (v_conversas));
  update agent_turn_traces set error_message = null, abort_reason = null, ferramentas = '[]'::jsonb
  where organization_id = p_org
    and (contact_id = p_contato or conversation_id = any (v_conversas));
  update ai_agent_runs set abort_reason = null
  where organization_id = p_org
    and (contact_id = p_contato or conversation_id = any (v_conversas));
  update ai_agent_runs set tool_calls = public.fn_lgpd_redigir_tool_calls(tool_calls)
  where organization_id = p_org
    and (contact_id = p_contato or conversation_id = any (v_conversas))
    and exists (select 1 from jsonb_array_elements(tool_calls) s
                 where coalesce(s->>'redacted', 'false')::boolean is not true);
  update ai_invocations set
    citations = '[]'::jsonb, error_payload = null, prompt_blob_path = null, response_blob_path = null
  where organization_id = p_org
    and (conversation_id = any (v_conversas) or message_id = any (v_mensagens));
  update before_send_traces set trace = '{}'::jsonb
  where organization_id = p_org and contact_id = p_contato;
  update llm_calls set error_message = null
  where organization_id = p_org and contact_id = p_contato;
  update automation_rule_runs set actions_result = '[]'::jsonb, error = null
  where organization_id = p_org and contact_id = p_contato;
  update agent_cases set
    title = p_rotulo, summary = '[resumo anonimizado]', blocker = '[bloqueio anonimizado]',
    context_snapshot = '{}'::jsonb
  where organization_id = p_org and id = any (v_casos);
  update agent_case_events set body = null, metadata = '{}'::jsonb
  where organization_id = p_org and case_id = any (v_casos);
  update agent_case_chat_messages set body = null
  where organization_id = p_org
    and (contact_id = p_contato or conversation_id = any (v_conversas) or case_id = any (v_casos));
  update demandas set assunto = null, proximo_passo = null
  where organization_id = p_org
    and (contact_id = p_contato or lead_id = any (v_negocios) or agent_case_id = any (v_casos));
  update golden_candidates set motivo = case when motivo is null then null else c_marca end
  where organization_id = p_org and lead_id = any (v_negocios);

  -- Scheduled and queued work: the job keeps its references, not the text.
  update followup_enrollments set last_error = null, timing_plan = null
  where organization_id = p_org and (contact_id = p_contato or lead_id = any (v_negocios));
  -- Only rows that change are locked. A signed-in user may not write follow-up
  -- turns (fn_followup_generation_write); their payload is internal references.
  update cron_jobs set payload = public.fn_lgpd_so_referencias(payload), last_error = null
  where organization_id = p_org and contact_id = p_contato
    and (last_error is not null or payload is distinct from public.fn_lgpd_so_referencias(payload));
  update job_queue set payload = public.fn_lgpd_so_referencias(payload), last_error = null
  where organization_id = p_org and contact_id = p_contato
    and (kind <> 'followup_turn' or auth.uid() is null)
    and (last_error is not null or payload is distinct from public.fn_lgpd_so_referencias(payload));
  insert into storage_redaction_queue (organization_id, bucket, object_path)
  select p_org, 'whatsapp-media', media_storage_path from send_ledger
   where organization_id = p_org and contact_id = p_contato
     and media_storage_path like p_org::text || '/%'
  on conflict (bucket, object_path) do nothing;
  update send_ledger set media_storage_path = null, last_error = null
  where organization_id = p_org and contact_id = p_contato;

  -- Orders keep amounts, currency, status, dates and the order number.
  update orders set
    payload = public.fn_lgpd_sem_identificadores(payload, v_pessoais)
  where organization_id = p_org and contact_id = p_contato;

  -- Calls of the person, including the ones made before the record existed.
  update voice_calls set
    peer_phone = p_rotulo, transcript = null, metadata = '{}'::jsonb,
    owner_user_id = null, created_by = null
  where organization_id = p_org and id = any (v_chamadas);

  -- Captures and ad clicks.
  update webhook_lead_captures set
    captured_name = null, captured_email = null, captured_phone = null,
    fields = '{}'::jsonb, utm = '{}'::jsonb, user_agent = null, remote_ip = null, reject_reason = null
  where organization_id = p_org
    and (contact_id = p_contato or lead_id = any (v_negocios)
         -- a capture linked to nobody: exact e-mail or number of the whole field
         or (contact_id is null and lead_id is null
             and (lower(btrim(captured_email)) = v_email
                  or regexp_replace(captured_phone, '\D', '', 'g') = any (v_tels))));
  update channel_comments set
    author_id = 'removido', author_username = null, author_name = null,
    text = case when text is null then null else '[comentário anonimizado]' end
  where organization_id = p_org and contact_id = p_contato;
  update agent_inbox_items t set title = 'Contato anonimizado.', body = null, negocios = '[]'::jsonb
  where organization_id = p_org and ref_id = any (p_ids)
    and not public.fn_lgpd_aviso_agrupado(t.title, t.body, t.negocios, p_ids::text[]);
  -- A Google click row is only its identifiers, and must keep one: it goes whole.
  delete from google_ads_click_refs where organization_id = p_org and contact_id = p_contato;
  -- meta_ads_click_refs: the 9681 triggers on `contacts` already clear the
  -- click identity and keep the campaign keys.
  update ad_conversion_dispatches set detail = null
  where organization_id = p_org and lead_id = any (v_negocios);

  -- The B2B person record, when no other live record uses it.
  select person_id into v_person from contacts where organization_id = p_org and id = p_contato;
  if v_person is not null and not exists (
       select 1 from contacts
        where organization_id = p_org and person_id = v_person and id <> p_contato and not is_anonymized) then
    update people set full_name = p_rotulo, normalized_name = null, email = null, notes = null
    where organization_id = p_org and id = v_person;
    update company_people set notes = null, job_title = null, department = null
    where organization_id = p_org and person_id = v_person;
  end if;
  -- A company keeps its contacts details unless they are exactly this person's
  -- and nobody else is linked to it.
  update companies co set
    email = case when lower(btrim(co.email)) = v_email then null else co.email end,
    phone = case when regexp_replace(co.phone, '\D', '', 'g') = any (v_tels) then null else co.phone end
  where co.organization_id = p_org
    and (lower(btrim(co.email)) = v_email or regexp_replace(co.phone, '\D', '', 'g') = any (v_tels))
    and not exists (select 1 from company_people cp
                     where cp.organization_id = p_org and cp.company_id = co.id
                       and cp.person_id is distinct from v_person);

  -- What only the anonymisation cascade and its own triggers reached; a delete
  -- needs it too. A no-op after them.
  perform public.fn_fila_de_remocao_de_arquivo(p_org, null, 'internal-media', a.storage_path)
    from crm_lead_attachments a
   where a.organization_id = p_org
     and a.lead_id in (select id from crm_leads where organization_id = p_org and contact_id = p_contato);
  delete from crm_lead_attachments a
   where a.organization_id = p_org
     and a.lead_id in (select id from crm_leads where organization_id = p_org and contact_id = p_contato);
  insert into storage_redaction_queue (organization_id, bucket, object_path)
  select p_org, 'whatsapp-media', media_storage_path from messages
   where organization_id = p_org and id = any (v_mensagens)
     and media_storage_path like p_org::text || '/%'
  on conflict (bucket, object_path) do nothing;
  update orders set
    payload = coalesce(payload, '{}'::jsonb) - 'customer' - 'customer_name' - 'customer_email'
      - 'customer_phone' - 'shipping_address' - 'billing_address' - 'contact_identification',
    customer_external_id = null, tracking_code = null
  where organization_id = p_org and contact_id = p_contato;
  update campaign_recipients set
    rendered_body = null, recipient_address = null, variables = '{}'::jsonb, last_error_detail = null
  where organization_id = p_org and contact_id = p_contato;
  -- The suppression itself (hash) stays: it is what keeps the number out.
  update campaign_suppressions set address_tail = null, reason = null
  where organization_id = p_org and contact_id = p_contato;
  update prospecting_candidates set suppression_salt = gen_random_bytes(32)
  where organization_id = p_org and contact_id = p_contato and suppression_salt is null;
  update prospecting_candidates set
    suppression_place = hmac(convert_to(place_id, 'UTF8'), suppression_salt, 'sha256'),
    suppression_phone = case when phone is null then null
      else hmac(convert_to(phone, 'UTF8'), suppression_salt, 'sha256') end,
    place_id = 'redacted:' || id::text, phone = null,
    data = jsonb_build_object('key', 'redacted:' || id::text),
    status = 'skipped', service_boundary = null, error = null
  where organization_id = p_org and contact_id = p_contato and place_id not like 'redacted:%';
  update import_rows set raw_data = '{}'::jsonb, normalized_data = '{}'::jsonb, error = null
  where organization_id = p_org and contact_id = p_contato;
  -- Exports already generated are the person's whole file: queued for removal.
  perform public.fn_lgpd_enfileirar_exportacoes(p_org, p_contato);
  update lgpd_requests set
    request_payload = public.fn_lgpd_sem_identificadores(request_payload, v_pessoais),
    error_message = null
  where organization_id = p_org and contact_id = p_contato;
end;
$$;
revoke all on function public.fn_lgpd_redigir_ligados(uuid, text) from public, anon, authenticated, service_role;

-- A request is finished only when nothing of its person is left in the queue; if
-- an item gave up, it goes back to review, where approving it resumes the work.
create or replace function public.fn_lgpd_concluir_pedidos()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update lgpd_requests r set status = 'pending_review', error_message = 'apagamento_por_concluir',
         result = r.result - 'aguarda_vinculos'
   where r.status = 'processing' and r.result ? 'aguarda_vinculos'
     and exists (select 1 from lgpd_apagamentos_pendentes p
                  where p.organization_id = r.organization_id and p.contact_id = r.contact_id
                    and p.status = 'falhado');
  with feitos as (
    update lgpd_requests r set status = 'completed', completed_at = now(), error_message = null,
           result = r.result - 'aguarda_vinculos'
     where r.status = 'processing' and r.result ? 'aguarda_vinculos'
       and not exists (select 1 from lgpd_apagamentos_pendentes p
                        where p.organization_id = r.organization_id and p.contact_id = r.contact_id)
    returning r.organization_id, r.id, r.contact_id
  )
  insert into api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
  select organization_id, 'lgpd.erasure_finished', 'lgpd_request', id, true,
         jsonb_build_object('contact_id', contact_id)
    from feitos;
end;
$$;
revoke all on function public.fn_lgpd_concluir_pedidos() from public, anon, authenticated;
grant execute on function public.fn_lgpd_concluir_pedidos() to service_role;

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

-- Claims the next item and COUNTS THE ATTEMPT before any work, in a transaction
-- of its own: an item that kills its process still runs out of attempts.
create or replace function public.fn_lgpd_reclamar_apagamento()
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  loop
    select * into r from lgpd_apagamentos_pendentes
     where status = 'pendente' and next_attempt_at <= now()
     order by antigo, next_attempt_at, created_at limit 1 for update skip locked;
    if not found then return null; end if;
    if r.attempts < 5 then
      update lgpd_apagamentos_pendentes
         set attempts = attempts + 1, next_attempt_at = now() + make_interval(mins => 5 * (attempts + 1))
       where id = r.id;
      return r.id;
    end if;
    update lgpd_apagamentos_pendentes set status = 'falhado' where id = r.id;
    perform public.fn_lgpd_avisar_apagamento(r.id, 'critical');
    perform public.fn_lgpd_concluir_pedidos();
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

-- One pass over one claimed item: the rows that only CITE the person, found by
-- id (never by name), in blocks walked by primary key, until the time budget is
-- spent. A pass that advances gives its attempt back; one that keeps being cut
-- works in smaller blocks. 'mais' = call again, 'adiado' = waiting for events.
create or replace function public.fn_lgpd_apagamento_passo(p_item uuid, p_ms int default 2000)
returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  c_tabelas constant text[] := array['agent_inbox_items', 'event_log', 'job_queue', 'cron_jobs',
    'agent_turn_traces', 'automation_rule_runs', 'idempotency_keys', 'incidents', 'merge_queue'];
  i lgpd_apagamentos_pendentes%rowtype;
  v_agulhas text[];
  v_muda text;
  v_onde text;
  v_bloco int;
  v_lidas int;
  v_ultima uuid;
  v_inicio timestamptz := clock_timestamp();
begin
  select * into i from lgpd_apagamentos_pendentes where id = p_item for update;
  if not found or i.status <> 'pendente' then return 'feito'; end if;
  v_agulhas := array(select x::text from unnest(i.ids) x);
  v_bloco := greatest(5000 >> greatest(i.attempts - 1, 0), 100);
  begin
    if i.antigo and i.etapa = 1 and i.cursor_id is null then
      perform public.fn_lgpd_redigir_ligados(i.id,
        coalesce((select display_name from contacts
                   where organization_id = i.organization_id and id = i.contact_id),
                 'Contato anonimizado'));
    end if;

    while i.etapa <= array_length(c_tabelas, 1) loop
      case c_tabelas[i.etapa]
        when 'agent_inbox_items' then
          v_muda := $q$negocios = case when public.fn_lgpd_aviso_agrupado(t.title, t.body, t.negocios, $5)
                                  then public.fn_lgpd_sem_negocios(t.negocios, $5) else '[]'::jsonb end,
            title = case when public.fn_lgpd_aviso_agrupado(t.title, t.body, t.negocios, $5)
                         then t.title else 'Contato anonimizado.' end,
            body = case when public.fn_lgpd_aviso_agrupado(t.title, t.body, t.negocios, $5) then t.body end$q$;
          v_onde := $q$t.title <> 'Contato anonimizado.'
            and (t.ref_id = any ($4) or public.fn_lgpd_cita(concat_ws(' ', t.title, t.body, t.negocios::text), $5))$q$;
        when 'event_log' then
          -- Pending events are not altered: they are cleaned once processed.
          -- `conteudo_esvaziado_em` is what the resend routes read (9761).
          v_muda := $q$payload = public.fn_lgpd_so_referencias(t.payload), last_error = null,
            metadata = public.fn_lgpd_so_referencias(t.metadata)
                       || jsonb_build_object('conteudo_esvaziado_em', now())$q$;
          v_onde := $q$t.status in ('done','dead') and t.event_type not like 'lgpd.%'
            and not t.metadata ? 'conteudo_esvaziado_em'
            and (t.entity_id = any ($4) or public.fn_lgpd_cita(t.payload::text, $5))$q$;
        when 'job_queue' then
          v_muda := $q$payload = public.fn_lgpd_so_referencias(t.payload), last_error = null$q$;
          v_onde := $q$t.status in ('done','failed','dead') and public.fn_lgpd_cita(t.payload::text, $5)$q$;
        when 'cron_jobs' then
          v_muda := $q$payload = public.fn_lgpd_so_referencias(t.payload), last_error = null$q$;
          v_onde := $q$public.fn_lgpd_cita(t.payload::text, $5)$q$;
        when 'agent_turn_traces' then
          v_muda := $q$error_message = null, abort_reason = null, ferramentas = '[]'::jsonb$q$;
          v_onde := $q$public.fn_lgpd_cita(to_jsonb(t)::text, $5)$q$;
        when 'automation_rule_runs' then
          v_muda := $q$actions_result = '[]'::jsonb, error = null$q$;
          v_onde := $q$public.fn_lgpd_cita(t.actions_result::text, $5)$q$;
        when 'idempotency_keys' then
          v_muda := $q$response_body = '{"redacted": true}'::jsonb$q$;
          v_onde := $q$public.fn_lgpd_cita(t.response_body::text, $5)$q$;
        when 'incidents' then
          v_muda := $q$payload = public.fn_lgpd_so_referencias(t.payload), resolution_note = null$q$;
          v_onde := $q$public.fn_lgpd_cita(t.payload::text, $5)$q$;
        else
          v_muda := $q$trigger_payload = public.fn_lgpd_so_referencias(t.trigger_payload),
            resolution = public.fn_lgpd_so_referencias(t.resolution)$q$;
          v_onde := $q$public.fn_lgpd_cita(concat_ws(' ', t.trigger_payload::text, t.resolution::text), $5)$q$;
      end case;
      execute format($q$
        with b as materialized (
          select id from public.%1$I
           where organization_id = $1 and ($2::uuid is null or id > $2) order by id limit $3
        ), u as (
          update public.%1$I t set %2$s from b where t.id = b.id and (%3$s) returning 1
        )
        select count(*), (array_agg(id order by id desc))[1] from b$q$, c_tabelas[i.etapa], v_muda, v_onde)
        into v_lidas, v_ultima
        using i.organization_id, i.cursor_id, v_bloco, i.ids, v_agulhas;
      if v_lidas < v_bloco then
        i.etapa := i.etapa + 1;
        i.cursor_id := null;
      else
        i.cursor_id := v_ultima;
      end if;
      exit when clock_timestamp() - v_inicio >= make_interval(secs => p_ms / 1000.0);
    end loop;

    if i.etapa <= array_length(c_tabelas, 1) then
      update lgpd_apagamentos_pendentes
         set etapa = i.etapa, cursor_id = i.cursor_id, attempts = 0, last_error = null, next_attempt_at = now()
       where id = i.id;
      return 'mais';
    end if;

    -- The audit row, its action, author and date always stay. Only the entries
    -- whose entity is this person lose personal data.
    if i.limpar_auditoria and i.contact_id is not null then
      update api_audit_log set metadata = public.fn_lgpd_so_referencias(metadata)
       where organization_id = i.organization_id
         and resource_type = 'contact' and resource_id = i.contact_id;
    end if;

    if exists (
      select 1 from event_log
       where organization_id = i.organization_id
         and status in ('pending','processing') and event_type not like 'lgpd.%'
         and (entity_id = any (i.ids) or public.fn_lgpd_cita(payload::text, v_agulhas))) then
      if i.created_at < now() - interval '7 days' then
        raise exception 'eventos por tratar ha mais de 7 dias';
      end if;
      update lgpd_apagamentos_pendentes
         set etapa = 1, cursor_id = null, antigo = false, attempts = 0,
             next_attempt_at = now() + interval '5 minutes'
       where id = i.id;
      return 'adiado';
    end if;

    update contacts
       set source_metadata = coalesce(source_metadata, '{}'::jsonb) || '{"vinculos_redigidos": true}'::jsonb
     where organization_id = i.organization_id and id = i.contact_id and is_anonymized;
    delete from lgpd_apagamentos_pendentes where id = i.id;
    return 'feito';
  exception when others then
    update lgpd_apagamentos_pendentes set
      last_error = left(sqlerrm, 300),
      status = case when attempts >= 5 then 'falhado' else status end
     where id = p_item;
    if i.attempts >= 5 then
      perform public.fn_lgpd_avisar_apagamento(p_item, 'critical');
      perform public.fn_lgpd_concluir_pedidos();
    end if;
    return 'falhou';
  end;
end;
$$;
revoke all on function public.fn_lgpd_apagamento_passo(uuid, int) from public, anon, authenticated;
grant execute on function public.fn_lgpd_apagamento_passo(uuid, int) to service_role;

-- A request about a record already anonymised, or one that gave up: take it up
-- again from the start and finish what is left.
create or replace function public.fn_lgpd_retomar_apagamento(p_org uuid, p_contato uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rotulo text;
begin
  select display_name into v_rotulo from contacts
   where organization_id = p_org and id = p_contato and is_anonymized;
  if not found then return; end if;
  perform public.fn_lgpd_redigir_ligados(
    public.fn_lgpd_enfileirar(p_org, p_contato, null, null, null, true), coalesce(v_rotulo, 'Contato anonimizado'));
end;
$$;
revoke all on function public.fn_lgpd_retomar_apagamento(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_lgpd_retomar_apagamento(uuid, uuid) to service_role;

-- Records anonymised before this change: queued here, worked in batches.
create or replace function public.fn_lgpd_enfileirar_anonimizados_antigos()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  for r in select id, organization_id from contacts
            where is_anonymized and not coalesce(source_metadata, '{}'::jsonb) ? 'vinculos_redigidos'
              and not exists (select 1 from lgpd_apagamentos_pendentes p
                               where p.organization_id = contacts.organization_id and p.contact_id = contacts.id)
  loop
    perform public.fn_lgpd_enfileirar(r.organization_id, r.id, null, null, null, true, true);
  end loop;
end;
$$;
revoke all on function public.fn_lgpd_enfileirar_anonimizados_antigos() from public, anon, authenticated;
grant execute on function public.fn_lgpd_enfileirar_anonimizados_antigos() to service_role;

-- Anonymisation: identifiers are taken at the flip (the cascade erases them next);
-- the linked rows are redacted at COMMIT, after the cascade has counted and queued
-- its own. Both stay inside the caller's transaction.
create or replace function public.fn_lgpd_vinculos_do_contato()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_item uuid;
  v_suporte jsonb;
begin
  -- A company being deleted takes everything with it.
  if not exists (select 1 from public.organizations where id = old.organization_id) then
    return old;
  end if;
  if tg_op = 'DELETE' then
    -- Records this one absorbed hold the same person: they go with it, or the
    -- foreign key would bring them back to the lists with name and number.
    delete from public.contacts where organization_id = old.organization_id and is_merged_into = old.id;
    -- A signed-in user deleting a record never touches the audit trail.
    v_item := public.fn_lgpd_enfileirar(old.organization_id, old.id, old.name, old.phone_number, old.email, false);
    perform public.fn_lgpd_redigir_ligados(v_item, 'Contato anonimizado');
    update public.lgpd_apagamentos_pendentes set exige_exclusao = false where id = v_item;
    -- One entry per deletion a person asked for, in the same transaction.
    if auth.uid() is not null and pg_trigger_depth() = 1 then
      v_suporte := public.fn_support_context();
      if v_suporte ->> 'organization_id' is distinct from old.organization_id::text then
        v_suporte := null;
      end if;
      insert into public.api_audit_log
        (organization_id, actor_user_id, action, resource_type, resource_id, request_id,
         acting_as_platform_admin, metadata)
      values (old.organization_id, auth.uid(), 'contact.deleted', 'contact', old.id,
        nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-request-id',
        v_suporte is not null and v_suporte ->> 'agency_id' is null,
        jsonb_build_object('actor_type', 'user') || coalesce(jsonb_strip_nulls(jsonb_build_object(
          'support_session_id', v_suporte -> 'id', 'support_access_mode', v_suporte -> 'access_mode',
          'support_auth_session_id', v_suporte -> 'auth_session_id', 'agency_id', v_suporte -> 'agency_id')),
          '{}'::jsonb));
    end if;
    return old;
  end if;
  -- Only the server can anonymise (request worker or the administration button),
  -- so both clean the audit entries of the record.
  perform public.fn_lgpd_enfileirar(new.organization_id, new.id, old.name, old.phone_number, old.email, true);
  -- Sent copies have no link column: matched to this person's own messages, now.
  perform public.fn_lgpd_apagar_copias_enviadas(new.organization_id, new.id);
  return new;
end;
$$;
revoke all on function public.fn_lgpd_vinculos_do_contato() from public, anon, authenticated, service_role;

create or replace function public.fn_lgpd_vinculos_ao_confirmar()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_item uuid;
begin
  select id into v_item from public.lgpd_apagamentos_pendentes
   where organization_id = new.organization_id and contact_id = new.id
   order by created_at desc limit 1;
  if v_item is null then return null; end if;
  perform public.fn_lgpd_redigir_ligados(v_item,
    coalesce((select display_name from public.contacts
               where organization_id = new.organization_id and id = new.id), 'Contato anonimizado'));
  -- Free text left on the record itself.
  update public.contacts set
    ai_authorized_reason = case when ai_authorized_reason is null then null else '(anonimizado)' end,
    blocked_reason = case when blocked_reason is null then null else '(anonimizado)' end,
    client_tag_by_system = null
  where organization_id = new.organization_id and id = new.id;
  return null;
end;
$$;
revoke all on function public.fn_lgpd_vinculos_ao_confirmar() from public, anon, authenticated, service_role;

-- A copy kept for the anti-repetition window goes when it is this person's text and
-- nobody else was sent the same one.
create or replace function public.fn_lgpd_apagar_copias_enviadas(p_org uuid, p_contato uuid)
returns void language sql security definer set search_path = public, extensions, pg_temp as $$
  with textos as (
    select m.channel_session_id, m.body from messages m
     where m.organization_id = p_org and m.contact_id = p_contato
       and m.direction = 'outbound' and m.body is not null
       and not exists (select 1 from messages o
                        where o.organization_id = p_org and o.contact_id <> p_contato
                          and o.direction = 'outbound' and o.body = m.body)
  )
  delete from outbound_copies c using textos t
   where c.organization_id = p_org and c.channel_session_id = t.channel_session_id
     and c.normalized_hash = encode(sha256(convert_to(btrim(regexp_replace(regexp_replace(
           lower(t.body), 'https://meet\.google\.com/[a-z0-9-]+/?', '[meet-link]', 'g'),
           '\s+', ' ', 'g')), 'UTF8')), 'hex');
$$;
revoke all on function public.fn_lgpd_apagar_copias_enviadas(uuid, uuid)
  from public, anon, authenticated, service_role;

-- Rows that only a conversation links to the person lose the link when it is
-- deleted (it goes before the record), so they are emptied as it goes.
create or replace function public.fn_lgpd_conversa_apagada()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.organizations where id = old.organization_id) then
    return old;
  end if;
  -- messages are deleted before their conversation: the copies were handled by their own trigger
  update ai_agent_runs set input_text = null, output_text = null, error_message = null,
    abort_reason = null, tool_calls = public.fn_lgpd_redigir_tool_calls(tool_calls)
  where organization_id = old.organization_id and conversation_id = old.id;
  update ai_invocations set
    citations = '[]'::jsonb, error_payload = null, prompt_blob_path = null, response_blob_path = null
  where organization_id = old.organization_id and conversation_id = old.id;
  update agent_turn_traces set error_message = null, abort_reason = null, ferramentas = '[]'::jsonb
  where organization_id = old.organization_id and conversation_id = old.id;
  update agent_case_chat_messages set body = null
  where organization_id = old.organization_id and conversation_id = old.id;
  update agent_case_events set body = null, metadata = '{}'::jsonb
  where organization_id = old.organization_id and case_id in (
    select id from agent_cases where organization_id = old.organization_id and conversation_id = old.id);
  update agent_cases set title = 'Contato anonimizado', summary = '[resumo anonimizado]',
    blocker = '[bloqueio anonimizado]', context_snapshot = '{}'::jsonb
  where organization_id = old.organization_id and conversation_id = old.id;
  insert into lgpd_apagamentos_pendentes (organization_id, ids)
  values (old.organization_id, array[old.id]);
  return old;
end;
$$;
revoke all on function public.fn_lgpd_conversa_apagada() from public, anon, authenticated, service_role;

create or replace function public.fn_lgpd_mensagens_apagadas()
returns trigger language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  delete from outbound_copies c
   using apagadas m
   where m.direction = 'outbound' and m.body is not null
     and c.organization_id = m.organization_id and c.channel_session_id = m.channel_session_id
     and c.normalized_hash = encode(sha256(convert_to(btrim(regexp_replace(regexp_replace(
           lower(m.body), 'https://meet\.google\.com/[a-z0-9-]+/?', '[meet-link]', 'g'),
           '\s+', ' ', 'g')), 'UTF8')), 'hex')
     and not exists (select 1 from messages o
                      where o.organization_id = m.organization_id and o.direction = 'outbound'
                        and o.body = m.body);
  return null;
end;
$$;
revoke all on function public.fn_lgpd_mensagens_apagadas() from public, anon, authenticated, service_role;

drop trigger if exists trg_lgpd_vinculos_ao_anonimizar on public.contacts;
create trigger trg_lgpd_vinculos_ao_anonimizar
  after update of is_anonymized on public.contacts
  for each row when (new.is_anonymized and not old.is_anonymized)
  execute function public.fn_lgpd_vinculos_do_contato();

drop trigger if exists trg_lgpd_vinculos_ao_confirmar on public.contacts;
create constraint trigger trg_lgpd_vinculos_ao_confirmar
  after update on public.contacts
  deferrable initially deferred
  for each row when (new.is_anonymized and not old.is_anonymized)
  execute function public.fn_lgpd_vinculos_ao_confirmar();

drop trigger if exists trg_lgpd_vinculos_ao_excluir on public.contacts;
create trigger trg_lgpd_vinculos_ao_excluir
  before delete on public.contacts
  for each row execute function public.fn_lgpd_vinculos_do_contato();

drop trigger if exists trg_lgpd_conversa_apagada on public.conversations;
create trigger trg_lgpd_conversa_apagada
  before delete on public.conversations
  for each row execute function public.fn_lgpd_conversa_apagada();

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
declare
  c record;
  v_item uuid;
begin
  if auth.uid() is not null and not (
       (p_org in (select public.fn_user_org_ids()) or public.fn_is_platform_admin_full())
       and (public.fn_role_at_least(p_org, 'agent') or public.fn_is_platform_admin_full())
       and public.fn_support_write_allowed(p_org)) then
    return false;
  end if;
  select name, phone_number, email into c from contacts where organization_id = p_org and id = p_contato;
  v_item := public.fn_lgpd_enfileirar(p_org, p_contato, c.name, c.phone_number, c.email, false);
  perform public.fn_lgpd_redigir_ligados(v_item, 'Contato anonimizado');
  update lgpd_apagamentos_pendentes set exige_exclusao = true where id = v_item;
  return true;
end;
$$;
revoke all on function public.fn_lgpd_antes_de_apagar(uuid, uuid) from public, anon;
grant execute on function public.fn_lgpd_antes_de_apagar(uuid, uuid) to authenticated, service_role;

-- Definer: it looks at the record WITHOUT the caller's row security.
create or replace function public.fn_lgpd_exigir_exclusao()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.lgpd_apagamentos_pendentes p
              where p.id = new.id
                and (p.exige_exclusao or exists (select 1 from public.contacts c
                      where c.organization_id = p.organization_id and c.id = p.contact_id))) then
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

-- A turn still running, or a late webhook, may write after the person was erased:
-- the row is kept (ids, dates, cost), its content is not. An erased record may
-- come back and write again, and that stays: only what is dated before the
-- erasure, or produced by the AI or an automation (which never address an erased
-- record), loses its content.
create or replace function public.fn_lgpd_texto_depois_do_apagamento()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_contato uuid := new.contact_id;
  v_apagado timestamptz;
begin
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
    if new.created_at > v_apagado then return new; end if;
    new.input_text := null;
    new.output_text := null;
    new.error_message := null;
    new.abort_reason := null;
    new.tool_calls := public.fn_lgpd_redigir_tool_calls(new.tool_calls);
  else
    if coalesce(new.performed_at, new.created_at) > v_apagado and new.actor_kind is distinct from 'ai' then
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

-- The pass over records anonymised before this change is queued, not run here.
select public.fn_lgpd_enfileirar_anonimizados_antigos();
