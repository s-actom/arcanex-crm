import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { CONTATO, ORG, colunasLigadas, residuo, semear } from "./lgpd-colunas-semeadura";

/**
 * EVERY TEXT OR JSON COLUMN THAT CAN HOLD A PERSON HAS A WRITTEN DECISION.
 *
 * The list of columns comes from the catalogue, so a new column (or table) fails
 * here until someone decides whether erasing a person empties it. The decision is
 * proven by behaviour: a person is seeded into every such column, erased, and the
 * database is scanned.
 */

/** Emptied (or replaced by a label) when the person is anonymised or deleted. */
const APAGAR = [
  "ad_conversion_dispatches.detail", "agent_case_chat_messages.body", "agent_case_events.body",
  "agent_case_events.metadata", "agent_cases.blocker", "agent_cases.context_snapshot", "agent_cases.summary",
  "agent_cases.title", "agent_inbox_items.body", "agent_inbox_items.negocios", "agent_inbox_items.ref_kind",
  "agent_inbox_items.title", "agent_turn_traces.abort_reason", "agent_turn_traces.error_message",
  "agent_turn_traces.ferramentas", "ai_agent_runs.abort_reason", "ai_agent_runs.error_message",
  "ai_agent_runs.input_text", "ai_agent_runs.output_text", "ai_agent_runs.tool_calls",
  "ai_invocations.citations", "ai_invocations.error_payload", "ai_invocations.prompt_blob_path",
  "ai_invocations.response_blob_path", "ai_reply_drafts.approved_body", "ai_reply_drafts.edited_body",
  "ai_reply_drafts.error_code", "ai_reply_drafts.feedback", "ai_reply_drafts.original_body",
  "ai_reply_drafts.proposals", "ai_reply_drafts.status", "ai_reply_drafts.trace",
  "api_audit_log.resource_type", "automation_rule_runs.actions_result",
  "automation_rule_runs.error", "before_send_traces.trace", "calendar_appointment_outlook.conflict_details",
  "calendar_appointment_outlook.last_error", "calendar_appointments.cancellation_reason",
  "calendar_appointments.description", "calendar_appointments.google_base_projection",
  "calendar_appointments.google_conflict", "calendar_appointments.google_etag",
  "calendar_appointments.google_pending_write", "calendar_appointments.google_sync_error",
  "calendar_appointments.guest_email", "calendar_appointments.location_details",
  "calendar_appointments.meeting_delivery", "calendar_appointments.meeting_last_error",
  "calendar_appointments.meeting_state", "calendar_appointments.meeting_url", "calendar_appointments.notes",
  "calendar_appointments.participant_key", "calendar_appointments.participant_name",
  "calendar_appointments.service_operation_request", "calendar_appointments.status",
  "calendar_appointments.title", "campaign_recipients.last_error_detail",
  "campaign_recipients.recipient_address", "campaign_recipients.rendered_body",
  "campaign_recipients.variables", "campaign_suppressions.address_tail", "campaign_suppressions.reason",
  "channel_comments.author_id", "channel_comments.author_name", "channel_comments.author_username",
  "channel_comments.text", "channel_session_groups.subject", "companies.phone", "company_people.department",
  "company_people.job_title", "company_people.notes", "contact_field_proposals.campo",
  "contact_field_proposals.motivo_recusa", "contact_field_proposals.status",
  "contact_field_proposals.trecho", "contact_field_proposals.valor_anterior",
  "contact_field_proposals.valor_proposto", "contact_identities.canal", "contact_identities.identificador",
  "contact_phones.origem", "contact_phones.phone_number", "contact_phones.rotulo", "contact_phones.tipo",
  "contact_phones.wa_lid", "contact_phones.whatsapp", "contacts.address_book_name",
  "contacts.ai_authorized_reason", "contacts.avatar_source", "contacts.avatar_storage_path",
  "contacts.blocked_reason", "contacts.busca_sem_acento", "contacts.busca_sem_acento_sem_agenda",
  "contacts.city", "contacts.client_tag_by_system", "contacts.complement", "contacts.consent",
  "contacts.contact_type", "contacts.cpf_encrypted", "contacts.cpf_hash", "contacts.custom_fields",
  "contacts.display_name", "contacts.district", "contacts.email", "contacts.email_normalized",
  "contacts.endereco_sem_acento", "contacts.kind", "contacts.name", "contacts.number",
  "contacts.phone_label", "contacts.phone_number", "contacts.phone_type", "contacts.phone_whatsapp",
  "contacts.social_identity", "contacts.source", "contacts.source_metadata", "contacts.state",
  "contacts.street", "contacts.tags", "contacts.wa_identity", "contacts.wa_lid", "contacts.zip_code",
 
 
 
 
  "conversation_drafts.body", "conversation_drafts.source", "conversation_notes.body",
  "conversation_notes.media_mime", "conversation_notes.media_storage_path", "conversations.active_intent",
  "conversations.last_handoff_reason", "conversations.last_message_preview", "conversations.metadata",
  "conversations.provider_conversation_id", "conversations.tags", "crm_lead_activities.evidence",
  "crm_lead_activities.metadata", "crm_lead_activities.payload", "crm_lead_activities.reason",
  "crm_lead_attachments.field_key", "crm_lead_attachments.file_name", "crm_lead_attachments.mime_type",
  "crm_lead_attachments.storage_path", "crm_lead_links.metadata", "crm_lead_links.target_kind",
  "crm_lead_reactivations.draft", "crm_lead_scores.ai_probability_evidence",
  "crm_lead_scores.ai_probability_reason", "crm_leads.custom_fields", "crm_leads.description",
  "crm_leads.external_id", "crm_leads.lost_reason", "crm_leads.nao_comercial_motivo",
  "crm_leads.source_metadata", "crm_leads.status", "crm_leads.tags", "crm_leads.title",
  "crm_leads.won_reason", "crm_proposal_items.descricao", "crm_proposals.briefing_json",
  "crm_proposals.condicoes", "crm_proposals.decision_reason", "crm_proposals.destinatario_nome",
  "crm_proposals.pagamento", "crm_proposals.pdf_path", "crm_proposals.rendered_snapshot",
  "crm_proposals.resumo_comercial", "crm_proposals.secoes_editadas", "crm_proposals.template_snapshot",
  "crm_proposals.titulo", "crm_proposals.ultima_falha_envio", "crm_proposals.version_reason",
  "crm_tasks.description", "crm_tasks.title", "cron_jobs.last_error",
  "cron_jobs.payload", "demandas.assunto", "demandas.proximo_passo",
  "entregas_de_aviso_de_caso.erro_detalhe", "event_log.entity_kind", "event_log.last_error",
  "event_log.metadata", "event_log.payload", "financial_entries.currency", "financial_entries.description",
  "financial_entries.direction", "financial_entries.origin", "financial_entries.status",
  "followup_delivery_events.event_type", "followup_delivery_events.idempotency_key",
  "followup_delivery_events.node_id", "followup_delivery_events.payload",
  "followup_enrollment_events.event_type", "followup_enrollment_events.idempotency_key",
  "followup_enrollment_events.node_id", "followup_enrollment_events.payload",
  "followup_enrollments.last_error", "followup_enrollments.timing_plan", "golden_candidates.motivo",
  "google_ads_click_refs.gbraid", "google_ads_click_refs.gclid", "google_ads_click_refs.query_raw",
  "google_ads_click_refs.wbraid", "idempotency_keys.response_body", "import_rows.error",
  "import_rows.normalized_data", "import_rows.raw_data", "incidents.payload", "incidents.resolution_note",
  "job_queue.catalog_presentation_snapshot", "job_queue.last_error", "job_queue.payload",
  "lead_checkpoints.commitments", "lead_checkpoints.declaracao", "lead_checkpoints.next_action",
  "lead_checkpoints.objections", "lead_checkpoints.rolling_summary", "lead_field_proposals.motivo_recusa",
  "lead_field_proposals.trecho", "lead_field_proposals.valor_anterior",
  "lead_field_proposals.valor_proposto", "lead_notes.body", "lead_notes.embedding", "lead_notes.headline",
  "lead_state.next_action", "lead_state.qualification", "lead_state_transitions.reason",
  "lgpd_requests.error_message", "llm_calls.error_message", "mcp_oauth_pedidos.code_verifier_encrypted",
  "mcp_oauth_pedidos.code_verifier_iv", "mcp_oauth_pedidos.code_verifier_tag", "mcp_oauth_pedidos.escopos",
  "mcp_oauth_pedidos.id", "mensagens_agendadas.body", "mensagens_agendadas.media_filename",
  "mensagens_agendadas.media_mime", "mensagens_agendadas.media_storage_path",
  "mensagens_agendadas.title", "merge_queue.resolution",
  "merge_queue.trigger_payload", "messages.body", "messages.error_message", "messages.external_id",
  "messages.media_derived_text", "messages.media_mime", "messages.media_storage_path", "messages.media_url",
  "messages.metadata", "meta_ads_click_refs.client_user_agent", 
  "meta_ctwa_click_dispatches.ctwa_clid", "meta_ctwa_click_dispatches.detail",
  "meta_ctwa_click_dispatches.event_id", "meta_ctwa_click_dispatches.reason",
  "meta_ctwa_click_dispatches.status", "orders.currency", "orders.customer_external_id",
  "orders.tracking_code", "passagens_de_atendimento.body", "passagens_de_atendimento.content",
  "passagens_de_atendimento.notes", "passagens_de_atendimento.tentativas", "passagens_de_atendimento.title",
  "people.email", "people.full_name", "people.normalized_name", "people.notes",
  "prospecting_candidates.data", "prospecting_candidates.error", "prospecting_candidates.phone",
  "prospecting_candidates.place_id", "prospecting_candidates.service_boundary",
  "prospecting_candidates.status", "prospecting_candidates.suppression_phone",
  "prospecting_candidates.suppression_place", "recurring_entries.name", "send_ledger.last_error",
  "send_ledger.media_storage_path", "storage_redaction_queue.bucket",
  "storage_redaction_queue.error_message", "storage_redaction_queue.status", "vendas_registradas.observacao",
  "vendas_registradas.tags", "voice_calls.metadata", "voice_calls.peer_phone", "voice_calls.transcript",
 
  "webhook_lead_captures.captured_email",
  "webhook_lead_captures.captured_name", "webhook_lead_captures.captured_phone",
  "webhook_lead_captures.fields", "webhook_lead_captures.reject_reason", "webhook_lead_captures.user_agent",
  "webhook_lead_captures.utm",
];

/** Free documents that are evidence: only the person's phone, e-mail and full name leave. */
const FILTRAR = [
  "orders.payload",
  "api_audit_log.metadata", "lgpd_requests.request_payload", "lgpd_requests.result",
];

/** Kept, and why. */
const MANTER: Record<string, string[]> = {
  "currency of an amount the accounts keep": [
    "ad_conversion_dispatches.currency", "crm_leads.currency", "crm_proposals.moeda",
    "pagamento_recebimentos.moeda", "recurring_entries.currency", "vendas_registradas.currency",
  ],
  "closed vocabulary, technical id or provider code": [
    "mensagens_agendadas.motivo", "mensagens_agendadas_envios.motivo",
    "ad_conversion_dispatches.event_id", "ad_conversion_dispatches.event_name",
    "ad_conversion_dispatches.google_action_id", "ad_conversion_dispatches.google_api",
    "ad_conversion_dispatches.google_customer_id", "ad_conversion_dispatches.google_login_customer_id",
    "ad_conversion_dispatches.meta_event_name", "ad_conversion_dispatches.platform",
    "ad_conversion_dispatches.reason", "ad_conversion_dispatches.remote_request_id",
    "ad_conversion_dispatches.status", "agent_case_chat_messages.author_kind",
    "agent_case_chat_messages.error_code", "agent_case_events.actor_kind", "agent_case_events.human_action",
    "agent_case_events.kind", "agent_cases.kind", "agent_cases.source", "agent_cases.status",
    "agent_inbox_items.kind", "agent_inbox_items.legacy_recovery_code", "agent_inbox_items.severity",
    "agent_inbox_items.status", "agent_turn_traces.error_code", "agent_turn_traces.model",
    "agent_turn_traces.preview_run_id", "agent_turn_traces.provider", "agent_turn_traces.status",
    "ai_agent_runs.error_code", "ai_agent_runs.status", "ai_invocations.finish_reason",
    "ai_invocations.invocation_kind", "ai_invocations.model", "ai_reply_drafts.service_boundary",
    "ai_router_decisions.origem", "ai_router_decisions.outcome", "api_audit_log.action",
    "api_audit_log.request_id", "appointment_recovery_receipts.result", "automation_rule_runs.status",
    "before_send_traces.tipo_envio", "before_send_traces.vetoed_code", "before_send_traces.vetoed_gate",
    "calendar_appointment_outlook.event_id", "calendar_appointment_outlook.external_calendar_id",
    "calendar_appointment_outlook.ical_uid", "calendar_appointment_outlook.resolution",
    "calendar_appointment_outlook.state", "calendar_appointments.authority",
    "calendar_appointments.created_by_kind", "calendar_appointments.external_status",
    "calendar_appointments.google_calendar_id", "calendar_appointments.google_event_id",
    "calendar_appointments.google_ical_uid", "calendar_appointments.location_kind",
    "calendar_appointments.outcome_source_kind", "calendar_appointments.service_booking_mode",
    "calendar_appointments.service_capacity_rule", "calendar_appointments.service_operation_key",
    "calendar_appointments.service_publication_mode", "calendar_appointments.source",
    "calendar_appointments.time_zone", "calendar_service_blocks.scope_kind",
    "campaign_recipients.eligibility_status", "campaign_recipients.exclusion_reason",
    "campaign_recipients.last_error_code", "campaign_recipients.status", "campaign_suppressions.source",
    "channel_comments.external_id", "channel_comments.platform", "channel_comments.post_id",
    "channel_comments.post_url", "channel_comments.provider", "channel_session_groups.group_chat_id",
    "contacts.carteira_origem", "contacts.locale", "conversations.assignee_kind", "conversations.channel",
    "conversations.group_chat_id", "conversations.rag_review_status", "conversations.status",
    "crm_lead_activities.actor_kind", "crm_lead_activities.source_module", "crm_lead_activities.type",
    "crm_lead_links.link_kind", "crm_lead_reactivations.status", "crm_lead_risk_states.bucket",
    "crm_lead_scores.ai_probability_band", "crm_leads.owner_kind", "crm_leads.recurring_period",
    "crm_leads.source", "crm_proposals.pricing_status", "crm_proposals.status", "crm_tasks.priority",
    "crm_tasks.source_kind", "crm_tasks.status", "cron_jobs.cancel_reason", "cron_jobs.cron_expr",
    "cron_jobs.job_kind", "cron_jobs.kind", "cron_jobs.tz", "demandas.dono_kind", "demandas.estado",
    "demandas.origem", "entregas_de_aviso_de_agendamento.alvo", "entregas_de_aviso_de_agendamento.destino",
    "entregas_de_aviso_de_agendamento.erro_codigo", "entregas_de_aviso_de_agendamento.evento",
    "entregas_de_aviso_de_agendamento.external_id", "entregas_de_aviso_de_agendamento.status",
    "entregas_de_aviso_de_agendamento.tipo", "entregas_de_aviso_de_caso.destino",
    "entregas_de_aviso_de_caso.erro_codigo", "entregas_de_aviso_de_caso.external_id",
    "entregas_de_aviso_de_caso.status", "event_log.consumed_by", "event_log.event_type", "event_log.status",
    "followup_enrollments.cancel_reason", "followup_enrollments.current_node_id",
    "followup_enrollments.outcome", "followup_enrollments.service_boundary", "followup_enrollments.status",
    "golden_candidates.estagio_confirmado", "golden_candidates.estagio_sugerido", "golden_candidates.fonte",
    "golden_candidates.skill", "google_ads_click_refs.token", "import_rows.status", "incidents.severity",
    "incidents.status", "incidents.type", "jev_observacoes.estado", "jev_observacoes.intencao_atual",
    "jev_observacoes.intencao_jev", "jev_observacoes.modelo", "jev_observacoes.rotulo_atual",
    "jev_observacoes.rotulo_jev", "jev_observacoes.tarefa", "jev_router_decisions.modelo_jev",
    "jev_router_decisions.modo", "jev_router_decisions.motivo_reserva", "jev_router_decisions.origem",
    "jev_router_decisions.revisao", "job_queue.kind", "job_queue.locked_by", "job_queue.status",
    "lead_field_proposals.campo", "lead_field_proposals.status", "lead_state.stage",
    "lead_state_transitions.from_stage", "lead_state_transitions.to_stage", "lgpd_requests.request_type",
    "lgpd_requests.scope", "lgpd_requests.source", "lgpd_requests.status", "llm_calls.error_code",
    "llm_calls.model", "llm_calls.motivo_da_queda", "llm_calls.origem_da_escolha", "llm_calls.provider",
    "llm_calls.purpose", "llm_calls.status", "mensagens_agendadas.inicio_local",
    "mensagens_agendadas.recorrencia", "mensagens_agendadas.se_desconectado", "mensagens_agendadas.status",
    "mensagens_agendadas.termino_local", "mensagens_agendadas.tz", "mensagens_agendadas_envios.status",
    "merge_queue.reason", "merge_queue.status", "messages.direction", "messages.error_code",
    "messages.media_derived_status", "messages.sent_via", "messages.status", "messages.template_language",
    "messages.type", "meta_ads_click_refs.token", "orders.external_provider", "orders.fulfillment_status",
    "orders.payment_method", "orders.status", "pagamento_recebimentos.provedor",
    "pagamento_recebimentos.status", "passagens_de_atendimento.aviso_motivo_codigo",
    "passagens_de_atendimento.motivo_codigo", "passagens_de_atendimento.motor",
    "passagens_de_atendimento.origem", "recurring_entries.direction", "satisfacao_do_atendimento.status",
    "send_ledger.status", "voice_calls.asterisk_channel_id", "voice_calls.direction",
    "voice_calls.end_reason", "voice_calls.handled_by", "voice_calls.provider", "voice_calls.status",
    "voice_calls.wacalls_call_id",
   
    "webhook_lead_captures.outcome",
  ],
  "written by the company or its team about its own setup": [
    "agent_turn_traces.kb_sources", "agent_turn_traces.skills", "ai_router_decisions.intent_name",
    "api_audit_log.actor_user_agent", "calendar_service_blocks.reason", "conversation_notes.created_by_name",
    "conversations.assigned_to_user_name", "crm_proposals.template_slug",
    "crm_proposals.template_slug_sugerido", "jev_router_decisions.intent_final",
    "jev_router_decisions.intent_jev", "jev_router_decisions.intent_tradicional", "messages.template_name",
    "meta_ads_click_refs.utm",
    // Campaign keys; `fbc`/`fbp` are removed by the 9681 triggers.
    "meta_ads_click_refs.query_raw", "webhook_lead_captures.origin", "webhook_lead_captures.source_name",
  ],
  "closed list enforced by a database CHECK": [
    "ai_router_decisions.motivo", "conversation_assignment_events.reason", "crm_tasks.prazo_motivo", "demandas.desfecho",
  ],
  "revoked at the provider, then deleted by the sweeper (fn_mcp_oauth_anonimizar)": [
    "contato_mcp_credenciais.access_token_encrypted", "contato_mcp_credenciais.access_token_iv", "contato_mcp_credenciais.access_token_tag", "contato_mcp_credenciais.escopos", "contato_mcp_credenciais.refresh_token_encrypted", "contato_mcp_credenciais.refresh_token_iv", "contato_mcp_credenciais.refresh_token_tag",
  ],
  "irreversible digest or salt": [
    "calendar_appointment_outlook.base_guest_hash", "calendar_appointment_outlook.base_text_hash",
    "campaign_suppressions.recipient_address_hash", "entregas_de_aviso_de_agendamento.corpo_hash",
    "entregas_de_aviso_de_caso.corpo_hash", "idempotency_keys.request_hash", "llm_calls.prefixo_hash",
    "prospecting_candidates.suppression_salt", "send_ledger.body_hash",
  ],
  "company's own connection, not the person": [
    "channel_sessions.conversa_pelo_celular_cria_negocio", "channel_sessions.datafy_phone_number_id",
    "channel_sessions.datafy_token_encrypted", "channel_sessions.datafy_waba_id",
    "channel_sessions.display_name", "channel_sessions.engine", "channel_sessions.label_color",
    "channel_sessions.meta_connection_origin", "channel_sessions.meta_phone_number_id",
    "channel_sessions.meta_token_encrypted", "channel_sessions.meta_waba_id",
    "channel_sessions.meta_webhook_override_erro", "channel_sessions.meta_webhook_override_uri",
    "channel_sessions.metadata", "channel_sessions.phone_number", "channel_sessions.provider",
    "channel_sessions.status", "channel_sessions.status_reason", "channel_sessions.telegram_bot_id",
    "channel_sessions.telegram_token_encrypted", "channel_sessions.twilio_account_sid",
    "channel_sessions.twilio_phone_number_sid", "channel_sessions.wacalls_jid",
    "channel_sessions.wacalls_session_id", "channel_sessions.waha_session_name",
    "channel_sessions.webchat_allowed_origins", "channel_sessions.webchat_public_key",
    "channel_sessions.webhook_path_token", "channel_sessions.webhook_secret_encrypted",
    "channel_sessions.zernio_account_id", "channel_sessions.zernio_profile_id",
    "channel_sessions.zernio_token_encrypted", "channel_sessions.zernio_webhook_id",
  ],
  "legal entity record; its e-mail and phone go only when they are the person's": [
    "companies.brasilapi_raw", "companies.city", "companies.cnpj", "companies.company_size",
    "companies.complement", "companies.district", "companies.email", "companies.enrichment_error",
    "companies.enrichment_status", "companies.legal_name", "companies.legal_nature",
    "companies.main_cnae_code", "companies.main_cnae_description", "companies.maps_url",
    "companies.normalized_cnpj", "companies.number", "companies.place_id", "companies.registration_status",
    "companies.secondary_cnaes", "companies.state", "companies.street", "companies.trade_name",
    "companies.website", "companies.zip_code",
  ],
  "reference or setting needed to repeat or prove the operation": [
    "crm_tasks.followup_node_id", "crm_tasks.plan_id", "crm_tasks.prazo_campo", "crm_tasks.recurrence",
    "idempotency_keys.endpoint", "idempotency_keys.key", "lgpd_requests.cascaded_to",
    "lgpd_requests.external_customer_id",
  ],
  "accounting reference of a payment or order": [
    "orders.external_id", "pagamento_recebimentos.aviso_token_hash", "pagamento_recebimentos.external_id",
  ],
  "the path the sweeper needs to delete the file": [
    "storage_redaction_queue.object_path",
  ],
  "team member invitation, not a contact": [
    "team_invites.email", "team_invites.interface_settings", "team_invites.inviter_name",
    "team_invites.role",
  ],
};

/** Raw channel deliveries: erased by the trigger of migration 9804 (package `permissoes`), tested there. */
const TRATADA_NA_9804 = [
  "webhook_events_log.error_message",
  "webhook_events_log.event_type",
  "webhook_events_log.external_id",
  "webhook_events_log.headers",
  "webhook_events_log.http_method",
  "webhook_events_log.payload_parsed",
  "webhook_events_log.provider",
  "webhook_events_log.raw_body",
  "webhook_events_log.signature_header",
  "webhook_events_log.status",
  "webhook_events_log.webhook_path_token",
];

const MANTIDAS = Object.values(MANTER).flat();

describe("LGPD: column inventory", () => {
  it("every linked text or json column is classified, and no entry is stale", () => {
    const todas = colunasLigadas();
    const decididas = [...APAGAR, ...FILTRAR, ...TRATADA_NA_9804, ...MANTIDAS];
    expect(todas.filter((c) => !decididas.includes(c)), "unclassified: decide erase or keep").toEqual([]);
    expect(decididas.filter((c) => !todas.includes(c)), "stale entry").toEqual([]);
    expect(new Set(decididas).size).toBe(decididas.length);
  });
});

/** Columns that still hold the seeded person and were supposed to be emptied. */
const sobra = () => residuo().filter((c) => APAGAR.includes(c));

describe("LGPD: erasing reaches every column marked to be erased", () => {
  let antes: string[] = [];
  beforeAll(() => {
    semear();
    antes = residuo();
    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG}','${CONTATO}',null);`);
  }, 600_000);

  it("control: the person was in those columns before", () => {
    expect(antes.length).toBeGreaterThan(300);
    for (const c of ["crm_leads.lost_reason", "crm_tasks.title", "calendar_appointments.participant_name"]) {
      expect(antes).toContain(c);
    }
  });

  it("nothing marked to be erased still holds them", () => {
    expect(sobra()).toEqual([]);
  });

  it("running it again changes nothing and does not fail", () => {
    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG}','${CONTATO}',null);`);
    expect(sobra()).toEqual([]);
  });
});
