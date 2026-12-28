-- manifest: **A handover caused by an AI failure has its own reason.** `passagens_de_atendimento.motivo_codigo` also accepts `falha_da_ia`. Idempotent; same value in `baseline.sql`.
-- A handover caused by an AI failure gets its own reason: "low confidence" told the team that the
-- assistant had judged the question, when it had not answered at all.
alter table public.passagens_de_atendimento
  drop constraint if exists passagens_de_atendimento_motivo_codigo_check;
alter table public.passagens_de_atendimento
  add constraint passagens_de_atendimento_motivo_codigo_check
  check (motivo_codigo in (
    'requested_human','suspected_optout','orcamento_de_ia','teto_do_visitante_anonimo','low_sentiment',
    'low_confidence','critical_stage','legal_mention','refund_mention',
    'caso_escalado','verificacao_manual','restricao_comercial','assinatura_indisponivel','falha_da_ia'));
