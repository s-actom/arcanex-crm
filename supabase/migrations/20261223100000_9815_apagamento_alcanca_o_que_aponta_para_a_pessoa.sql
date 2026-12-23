-- manifest: **Erasing a person (anonymise or delete) reaches every record that points at them.** Records linked only through a conversation, deal, call or case, and copies of their text in queues and logs, are emptied by one function run from both paths; amounts, dates and ids stay.
-- Erasing a person (anonymise or delete) reaches every record that points at them.
--
-- `fn_lgpd_cascade_redact_contact` and the triggers on `contacts` reach what hangs
-- on `contact_id`. Records that point at the person only through a conversation, a
-- deal, a call or a case, and copies of their text in queues and logs, stayed
-- readable; deleting the record reached none of them. This function is the single
-- list for those, run by both paths. The column-by-column decision, with the fence
-- that fails on an unclassified column, is tests/invariants/lgpd-inventario-de-colunas.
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

create or replace function public.fn_lgpd_redigir_vinculos(
  p_org uuid,
  p_contato uuid,
  p_rotulo text,
  p_nome text,
  p_telefone text,
  p_email text
) returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  c_marca constant text := '(anonimizado)';
  v_conversas uuid[];
  v_negocios uuid[];
  v_chamadas uuid[];
  v_casos uuid[];
  v_compromissos uuid[];
  v_mensagens uuid[];
  v_tels text[];      -- digits, at least 8, of every phone of the person
  v_pessoais text[];  -- phone digits, e-mail and full name
  v_agulhas text[];   -- the above plus every id of the person's records
  v_person uuid;
begin
  select coalesce(array_agg(id), '{}') into v_conversas
    from conversations where organization_id = p_org and contact_id = p_contato;
  -- A deal only linked through crm_lead_links that has ANOTHER owner keeps its text.
  select coalesce(array_agg(l.id), '{}') into v_negocios
    from crm_leads l
   where l.organization_id = p_org
     and (l.contact_id = p_contato
          or (l.contact_id is null and exists (
                select 1 from crm_lead_links k
                 where k.organization_id = p_org and k.lead_id = l.id
                   and k.target_kind = 'contact' and k.target_id = p_contato)));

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

  select coalesce(array_agg(id), '{}') into v_chamadas
    from voice_calls
   where organization_id = p_org
     and (contact_id = p_contato
          or (contact_id is null and (lead_id = any (v_negocios)
              or regexp_replace(peer_phone, '\D', '', 'g') = any (v_tels))));
  select coalesce(array_agg(id), '{}') into v_casos
    from agent_cases
   where organization_id = p_org
     and (conversation_id = any (v_conversas) or lead_id = any (v_negocios));
  select coalesce(array_agg(id), '{}') into v_compromissos
    from calendar_appointments
   where organization_id = p_org
     and (contact_id = p_contato or conversation_id = any (v_conversas));

  select coalesce(array_agg(id), '{}') into v_mensagens
    from messages where organization_id = p_org and conversation_id = any (v_conversas);

  v_pessoais := v_tels;
  if nullif(btrim(p_email), '') is not null then
    v_pessoais := v_pessoais || lower(btrim(p_email));
  end if;
  -- A single word is too common to search for in free text.
  if btrim(coalesce(p_nome, '')) like '% %' then
    v_pessoais := v_pessoais || lower(btrim(p_nome));
  end if;
  v_agulhas := v_pessoais
    || array(select x::text from unnest(
         array[p_contato] || v_conversas || v_negocios || v_chamadas || v_casos || v_compromissos) x);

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
    and (contact_id = p_contato or conversation_id = any (v_conversas)
         or public.fn_lgpd_cita(to_jsonb(agent_turn_traces)::text, v_agulhas));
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
  where organization_id = p_org
    and (contact_id = p_contato or public.fn_lgpd_cita(actions_result::text, v_agulhas));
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
  where organization_id = p_org and public.fn_lgpd_cita(to_jsonb(golden_candidates)::text, v_agulhas);

  -- Scheduled and queued work: the job keeps its references, not the text.
  update followup_enrollments set last_error = null, timing_plan = null
  where organization_id = p_org and (contact_id = p_contato or lead_id = any (v_negocios));
  -- Only rows that change are locked.
  update cron_jobs set payload = public.fn_lgpd_so_referencias(payload), last_error = null
  where organization_id = p_org
    and (last_error is not null or payload is distinct from public.fn_lgpd_so_referencias(payload))
    and (contact_id = p_contato or public.fn_lgpd_cita(payload::text, v_agulhas));
  -- A signed-in user may not write follow-up turns (fn_followup_generation_write);
  -- their payload is internal references, and deleting the contact removes them.
  update job_queue set payload = public.fn_lgpd_so_referencias(payload), last_error = null
  where organization_id = p_org
    and (kind <> 'followup_turn' or auth.uid() is null)
    and (last_error is not null or payload is distinct from public.fn_lgpd_so_referencias(payload))
    and (contact_id = p_contato or public.fn_lgpd_cita(payload::text, v_agulhas));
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
    fields = '{}'::jsonb, utm = '{}'::jsonb, user_agent = null, reject_reason = null
  where organization_id = p_org
    and (contact_id = p_contato or lead_id = any (v_negocios));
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
    update people set full_name = p_rotulo, email = null, notes = null
    where organization_id = p_org and id = v_person;
    update company_people set notes = null, job_title = null, department = null
    where organization_id = p_org and person_id = v_person;
  end if;
  update companies set
    email = case when lower(email) = lower(btrim(p_email)) then null else email end,
    phone = case when regexp_replace(phone, '\D', '', 'g') = any (v_tels) then null else phone end
  where organization_id = p_org
    and (lower(email) = lower(btrim(p_email)) or regexp_replace(phone, '\D', '', 'g') = any (v_tels));

  -- Copies that carry no link column: found by what they cite.
  update agent_inbox_items set
    title = 'Contato anonimizado.', body = null, negocios = '[]'::jsonb
  where organization_id = p_org
    and (public.fn_lgpd_cita(ref_id::text, v_agulhas)
         or public.fn_lgpd_cita(concat_ws(' ', title, body, negocios::text), v_agulhas));
  update event_log set
    payload = public.fn_lgpd_so_referencias(payload),
    last_error = null,
    -- The mark the resend routes read to refuse an incomplete event (9761).
    metadata = public.fn_lgpd_so_referencias(metadata)
               || jsonb_build_object('conteudo_esvaziado_em', now())
  where organization_id = p_org
    and event_type not like 'lgpd.%'
    and (public.fn_lgpd_cita(entity_id::text, v_agulhas)
         or public.fn_lgpd_cita(payload::text, v_agulhas));
  update idempotency_keys set response_body = '{"redacted": true}'::jsonb
  where organization_id = p_org and public.fn_lgpd_cita(response_body::text, v_agulhas);
  update api_audit_log set metadata = public.fn_lgpd_sem_identificadores(metadata, v_pessoais)
  where organization_id = p_org and public.fn_lgpd_cita(metadata::text, v_pessoais);
  update incidents set
    payload = public.fn_lgpd_so_referencias(payload), resolution_note = null
  where organization_id = p_org and public.fn_lgpd_cita(payload::text, v_agulhas);
  update merge_queue set
    trigger_payload = public.fn_lgpd_so_referencias(trigger_payload),
    resolution = public.fn_lgpd_so_referencias(resolution)
  where organization_id = p_org
    and public.fn_lgpd_cita(concat_ws(' ', trigger_payload::text, resolution::text), v_agulhas);
  update lgpd_requests set
    request_payload = public.fn_lgpd_sem_identificadores(request_payload, v_pessoais),
    result = public.fn_lgpd_sem_identificadores(result, v_pessoais),
    error_message = null
  where organization_id = p_org
    and (contact_id = p_contato
         or public.fn_lgpd_cita(concat_ws(' ', request_payload::text, result::text), v_pessoais));
end;
$$;

revoke all on function public.fn_lgpd_so_referencias(jsonb, text) from public, anon;
revoke all on function public.fn_lgpd_cita(text, text[]) from public, anon;
revoke all on function public.fn_lgpd_sem_identificadores(jsonb, text[]) from public, anon;
grant execute on function public.fn_lgpd_so_referencias(jsonb, text) to authenticated, service_role;
grant execute on function public.fn_lgpd_cita(text, text[]) to authenticated, service_role;
grant execute on function public.fn_lgpd_sem_identificadores(jsonb, text[]) to authenticated, service_role;
revoke all on function public.fn_lgpd_redigir_vinculos(uuid, uuid, text, text, text, text)
  from public, anon, authenticated, service_role;

-- Both paths: the anonymisation flip and the deletion of the record. Either way it
-- runs inside the caller's transaction, so a failure undoes the whole erasure.
create or replace function public.fn_lgpd_vinculos_do_contato()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    perform public.fn_lgpd_redigir_vinculos(old.organization_id, old.id, 'Contato anonimizado',
      old.name, old.phone_number, old.email);
    return old;
  end if;
  perform public.fn_lgpd_redigir_vinculos(new.organization_id, new.id,
    coalesce(new.display_name, 'Contato anonimizado'), old.name, old.phone_number, old.email);
  -- Free text left on the record itself (never on delete: the row is going away).
  update public.contacts set
    ai_authorized_reason = case when ai_authorized_reason is null then null else '(anonimizado)' end,
    blocked_reason = case when blocked_reason is null then null else '(anonimizado)' end,
    client_tag_by_system = null
  where organization_id = new.organization_id and id = new.id;
  return new;
end;
$$;
revoke all on function public.fn_lgpd_vinculos_do_contato() from public, anon, authenticated, service_role;

drop trigger if exists trg_lgpd_vinculos_ao_anonimizar on public.contacts;
create trigger trg_lgpd_vinculos_ao_anonimizar
  after update of is_anonymized on public.contacts
  for each row when (new.is_anonymized and not old.is_anonymized)
  execute function public.fn_lgpd_vinculos_do_contato();

drop trigger if exists trg_lgpd_vinculos_ao_excluir on public.contacts;
create trigger trg_lgpd_vinculos_ao_excluir
  before delete on public.contacts
  for each row execute function public.fn_lgpd_vinculos_do_contato();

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

  return found;
end;
$$;
revoke execute on function public.fn_apagar_contato_com_historico(uuid, uuid) from public, anon;
grant  execute on function public.fn_apagar_contato_com_historico(uuid, uuid) to authenticated, service_role;

-- Records anonymised before this change: their links are still found by id.
-- The key in source_metadata makes the pass run once per record.
do $$
declare r record;
begin
  for r in select id, organization_id, display_name from public.contacts
            where is_anonymized and not coalesce(source_metadata, '{}'::jsonb) ? 'vinculos_redigidos'
  loop
    perform public.fn_lgpd_redigir_vinculos(r.organization_id, r.id,
      coalesce(r.display_name, 'Contato anonimizado'), null, null, null);
    update public.contacts
       set source_metadata = coalesce(source_metadata, '{}'::jsonb) || '{"vinculos_redigidos": true}'::jsonb
     where id = r.id and organization_id = r.organization_id;
  end loop;
end $$;
