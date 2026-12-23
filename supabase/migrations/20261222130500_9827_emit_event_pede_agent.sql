-- manifest: **A viewer no longer emits events.** `emit_event` (and `fn_log_event`, which delegates to it) asked for `viewer`, and an event can fire automations.
--
-- The server (no `auth.uid()`) is unchanged. The one viewer path that depended on it, the profile action, now emits
-- with the service role. Mirrored in the `supabase/baseline.sql` appendix.

-- True unless the id EXISTS in the organization as something the caller cannot see (9827, direct calls only).
-- Looked up in all five tables: several consumers read an id without reading its `entity_kind`.
create or replace function public.fn_sessao_ve_a_entidade(p_org uuid, p_id uuid)
returns boolean language sql stable security definer set search_path = public as $ve$
  select p_id is null or not (
    exists (select 1 from public.crm_leads l where l.organization_id = p_org and l.id = p_id
               and not public.fn_can_view_lead(l.organization_id, l.owner_user_id))
    or exists (select 1 from public.conversations c where c.organization_id = p_org and c.id = p_id
               and not public.fn_sessao_ve_a_conversa(c))
    or exists (select 1 from public.messages m join public.conversations c on c.id = m.conversation_id
               where m.organization_id = p_org and m.id = p_id and not public.fn_sessao_ve_a_conversa(c))
    or exists (select 1 from public.calendar_appointments a where a.organization_id = p_org and a.id = p_id
               and not (public.fn_can_view_appointment(a.organization_id, a.owner_user_id)
                        or (a.organization_id in (select public.fn_user_org_ids())
                            and public.fn_colegas_podem_mexer_na_agenda(a.organization_id))))
    -- The contact read policy, which only narrows with "hide other sellers' contacts". CASE: the per-contact
    -- helper raises for a non member, so it is asked last.
    or exists (select 1 from public.contacts k where k.organization_id = p_org and k.id = p_id
               and not case
                 when public.fn_is_platform_admin() then true
                 when p_org in (select s.organization_id from public.fn_contact_scope() s where s.org_wide_read) then true
                 when p_org not in (select s.organization_id from public.fn_contact_scope() s) then false
                 else coalesce(k.created_by_user_id = auth.uid(), false)
                      or public.fn_contact_visivel_por_dono(k.organization_id, k.id, k.created_by_user_id) end)
  );
$ve$;
revoke execute on function public.fn_sessao_ve_a_entidade(uuid, uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.emit_event(p_event_type text, p_entity_kind text, p_entity_id uuid, p_payload jsonb DEFAULT '{}'::jsonb, p_metadata jsonb DEFAULT '{}'::jsonb, p_organization_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid;
  v_event_id uuid;
  v_contact uuid;
  v_origin jsonb;
  v_stack text;
  v_frames text[];
  v_direct boolean;
begin
  -- message.received nasce somente do INSERT inbound interno. Um chamador
  -- público não pode reapresentar uma mensagem existente como evento novo.
  -- `ai.case_opened`/`ai.case_closed` entram pela mesma razão (0279): o caso é
  -- do motor, e um evento de caso forjado por login move o funil e acorda o
  -- agente em nome de uma decisão que ninguém tomou.
  -- `contact.birthday` entra pela 0551: só o cron (`contact-birthdays`, sem
  -- sessão) o emite, e a partir desta migration ele alcança a origem e manda
  -- WhatsApp de verdade — forjado por login, seria envio em nome de um
  -- aniversário que ninguém fez.
  -- `contact.phone_added` entra pela 0670, pela mesma razão do aniversário:
  -- quem o emite é o servidor (o PATCH de contatos, com a chave de serviço,
  -- depois de gravar o número), e ele alcança a origem e manda WhatsApp.
  -- `lead.date_field_due` entra pela 0743, como o aniversário: quem o emite é
  -- só o cron `lead-date-field-due` (sem sessão), e a partir dela ele alcança a
  -- origem e manda WhatsApp.
  -- `lead.stage_stale` entra pela 9206, pela mesma razão do gatilho de data do
  -- funil: quem o emite é só a varredura `lead-time-triggers` (sem sessão), e
  -- a partir dela ele alcança a origem e manda WhatsApp — forjado por login,
  -- seria envio em nome de uma etapa que ninguém parou.
  -- `lead.score_band_changed` entra pela 9744, pela mesma razão: quem o emite é
  -- só o escritor da nota (`lib/leads/score-writer.ts`, pelo servidor, com a
  -- chave de serviço), depois de gravar uma faixa nova — e o tipo dispara
  -- automação que manda mensagem ao cliente. Forjado por login, seria envio em
  -- nome de uma mudança de faixa que ninguém mediu.
  -- Revogação do turno é fato da tomada nativa, nunca um pedido do login.
  -- `conversation.closed` entra pela 9212: quem o emite é o gatilho do
  -- encerramento (o servidor), e a partir dele uma automação reage ao
  -- atendimento encerrado e manda mensagem ao cliente — forjado por login,
  -- seria mensagem em nome de um encerramento que ninguém fez.
  -- `ai.case_updated` entra pela 9240: quem o emite é o servidor, na mesma
  -- transação da resposta do cliente, e ele manda WhatsApp à equipe com um
  -- comando preso àquela atualização — forjado por login, seria um ciclo de
  -- atendimento que ninguém abriu.
  -- `satisfaction.rated` entra pela 9637, como o encerramento (9212) e o
  -- aniversário (0551): quem o emite é o servidor, na mesma transação que
  -- gravou a nota, e o tipo dispara automação que manda mensagem ao cliente —
  -- então ele não é um pedido que a sessão faz.
  if auth.uid() is not null and p_event_type in (
    'message.received','appointment.outcome_confirmed',
    'ai.case_opened','ai.case_closed','ai.case_updated','contact.birthday','contact.phone_added',
    'lead.date_field_due','lead.stage_stale','lead.score_band_changed','conversation.autonomous_turn_revoked',
    'conversation.closed','satisfaction.rated'
  ) then
    raise exception 'reserved_message_received' using errcode='42501';
  end if;
  -- Desfecho e responsável do negócio só nascem do gatilho de `crm_leads`
  -- (`fn_emit_event_on_lead_change`), quando a linha muda de fato. Nenhum
  -- emissor do app os pede por RPC; os consumidores produzem efeito real
  -- (push, webhook de saída, conversão de anúncio).
  if auth.uid() is not null
     and p_event_type in ('lead.won','lead.lost','lead.reopened','lead.assigned')
     and coalesce(current_setting('arcanex.desfecho_pelo_negocio', true), '') <> 'on' then
    raise exception 'reserved_message_received' using errcode='42501';
  end if;
  -- Estes campos autorizam efeitos operacionais; não são payload público.
  if auth.uid() is not null and (
    coalesce(p_payload,'{}'::jsonb) ?| array['service_origin','service_boundary']
    or coalesce(p_metadata,'{}'::jsonb) ?| array['service_origin','service_boundary']
  ) then raise exception 'reserved_service_origin' using errcode='42501'; end if;
  v_org_id := coalesce(p_organization_id, (public.fn_support_context()->>'organization_id')::uuid);
  if v_org_id is null then
    select organization_id into v_org_id
      from public.user_organizations
      where user_id = auth.uid() and revoked_at is null
      limit 1;
  end if;
  if v_org_id is null then
    raise exception 'emit_event: organization_id obrigatorio';
  end if;

  -- Before the role: a read-only support session counts as `viewer` and must keep its own refusal.
  if not public.fn_support_write_allowed(v_org_id) then raise exception 'support_readonly' using errcode='42501'; end if;

  if auth.uid() is not null
     and not public.fn_role_at_least(v_org_id, 'agent') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'emit_event: caller must hold at least the agent role in the organization';
  end if;

  -- A DIRECT call from the session (RPC, alone or through fn_log_event). Triggers and database functions that emit
  -- on behalf of an operation they already authorized keep another frame on the stack and are not checked again.
  get diagnostics v_stack = pg_context;
  -- Told by the SHAPE of the stack, never by words that `lc_messages` translates: this frame alone, or this frame
  -- and the one of `fn_log_event` (function signatures are not translated).
  v_frames := string_to_array(v_stack, E'\n');
  v_direct := auth.uid() is not null
    and (cardinality(v_frames) = 1 or (cardinality(v_frames) = 2 and position('fn_log_event(' in v_frames[2]) > 0));
  if v_direct then
    -- Types that drive automations and that no route emits with the session.
    if p_event_type in ('message.failed', 'lead.silent_for', 'voice_call.missed', 'instagram.comment',
                        'order.created', 'order.paid', 'order.payment_refused', 'order.tracking_updated',
                        'cart.abandoned')
       or p_event_type like 'hotelaria.%' then
      raise exception 'reserved_event_type' using errcode = '42501';
    end if;
    -- An id the database would read in another spelling (no hyphens, braces, spaces) is refused, not skipped.
    if exists (select 1 from jsonb_each(coalesce(p_payload, '{}'::jsonb)) e
                where e.key in ('lead_id', 'conversation_id', 'appointment_id', 'message_id', 'inbound_message_id', 'contact_id')
                  and jsonb_typeof(e.value) <> 'null'
                  and not (jsonb_typeof(e.value) = 'string' and e.value #>> '{}' ~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$')) then
      raise exception 'payload_id_invalid' using errcode = '22023';
    end if;
    if exists (select 1 from unnest(array[p_entity_id, (p_payload->>'lead_id')::uuid, (p_payload->>'conversation_id')::uuid,
                 (p_payload->>'appointment_id')::uuid, (p_payload->>'message_id')::uuid,
                 (p_payload->>'inbound_message_id')::uuid, (p_payload->>'contact_id')::uuid]) x(id)
                where not public.fn_sessao_ve_a_entidade(v_org_id, x.id)) then
      raise exception 'entity_not_visible' using errcode = '42501';
    end if;
  end if;

  -- A ORIGEM E RESERVADA AO SERVIDOR — ENTAO O SERVIDOR TEM DE ESCREVE-LA.
  --
  -- O bloco acima recusa `service_origin` vindo de chamador autenticado (42501,
  -- e com razao: e o campo que AUTORIZA efeito operacional, nao payload
  -- publico). So que ninguem o escrevia no lugar dele. Efeito medido: quem move
  -- o negocio pela IA carimba a origem no servidor (`agent-stage-sync`,
  -- `appointment-stage-move`, `handoff-stage-move`) e o follow-up nasce; quem
  -- move PELO QUADRO — o operador, pela rota HTTP autenticada — emitia um
  -- evento SEM origem, `fn_service_event_origin` caia no `service_stale` final
  -- (40001), `serviceForEvent` engolia como `stale_origin` e o follow-up nunca
  -- nascia. Sem erro em lugar nenhum: o gatilho de etapa era inalcancavel pelo
  -- caminho que o produto oferece na tela.
  --
  -- O retrato e tirado AQUI, no instante da emissao, que e exatamente a
  -- semantica de procedencia que a 0223 quer: "quando este evento nasceu, o
  -- atendimento estava assim". A resolucao do contato vem da mesma tabela de
  -- `fn_service_event_contact` — se ela nao souber resolver o tipo, nao ha o que
  -- carimbar e o evento segue sem origem, como antes.
  if not (coalesce(p_payload,'{}'::jsonb) ? 'service_origin')
     and not (coalesce(p_metadata,'{}'::jsonb) ? 'service_origin') then
    select f.contact_id into v_contact
      from public.fn_service_event_contact(v_org_id, p_event_type, p_entity_kind, p_entity_id) f;
    if v_contact is not null
       and exists(select 1 from public.contacts
                   where organization_id=v_org_id and id=v_contact
                     and not is_anonymized and is_merged_into is null) then
      v_origin := jsonb_build_object('kind','command',
        'observed', public.fn_service_observe_command(v_org_id, v_contact));
    end if;
  end if;

  insert into public.event_log
    (organization_id, event_type, entity_kind, entity_id, payload, metadata)
  values
    (v_org_id, p_event_type, p_entity_kind, p_entity_id,
     coalesce(p_payload, '{}'::jsonb)
       || case when v_origin is null then '{}'::jsonb else jsonb_build_object('service_origin', v_origin) end,
     coalesce(p_metadata, '{}'::jsonb)
       || jsonb_build_object('emitted_at', extract(epoch from now())))
  returning id into v_event_id;

  return v_event_id;
end $function$;

revoke execute on function public.emit_event(text, text, uuid, jsonb, jsonb, uuid) from public, anon;
grant  execute on function public.emit_event(text, text, uuid, jsonb, jsonb, uuid) to authenticated, service_role;
