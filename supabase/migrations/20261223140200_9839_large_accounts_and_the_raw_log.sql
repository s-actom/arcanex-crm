-- 9839 - large accounts finish in time, and the raw webhook log keeps nobody
-- manifest: **Large accounts finish in time, and an emptied webhook delivery keeps nobody.** The number inside the message id and the error text leaves with the body of the delivery (7 days, or the pass of an erasure). Anonymising a person no longer empties another contact's deal that only names them, nor the B2B person another record uses. The inbox counts take tenths of a second on a large account, not seconds. Clearing the data of a company that keeps receiving messages finishes. A company of any size can be deleted: it goes in batches, and an interrupted deletion resumes.

-- ==== 1. The raw webhook log: an emptied delivery holds nobody ====
-- The 7-day retention and the pass of an erasure (9804) took the body and left the number inside the id the channel
-- gave the message (`false_<number>@c.us_<id>`) and, at times, in the error text, for the 90 days of the row. One rule
-- where a delivery is emptied, whoever empties it: the addresses go, the message id and the reason stay.
create or replace function public.fn_webhook_esvaziar_ao_fechar() returns trigger
language plpgsql set search_path = public as $$
begin
  new.raw_body := null; new.payload_parsed := null; new.headers := null; new.archived_at := coalesce(new.archived_at, now());
  new.external_id   := nullif(regexp_replace(new.external_id, '[^_]*@[^_]*', '', 'g'), '');
  new.error_message := regexp_replace(new.error_message, '\S*@\S*|\+?\d[\d ().-]{6,}\d', '[…]', 'g');
  return new;
end $$;
revoke execute on function public.fn_webhook_esvaziar_ao_fechar() from public, anon, authenticated;
create or replace trigger trg_webhook_esvaziar_ao_arquivar before update of archived_at on public.webhook_events_log
  for each row when (new.archived_at is not null and old.archived_at is null)
  execute function public.fn_webhook_esvaziar_ao_fechar();
-- Deliveries emptied before this rule: the trigger never sees them again.
update public.webhook_events_log
   set external_id = nullif(regexp_replace(external_id, '[^_]*@[^_]*', '', 'g'), ''),
       error_message = regexp_replace(error_message, '\S*@\S*|\+?\d[\d ().-]{6,}\d', '[…]', 'g')
 where archived_at is not null
   and (external_id like '%@%' or error_message ~ '@|\d[\d ().-]{6,}\d');

-- ==== 2. Anonymising a person does not empty what belongs to somebody else ====
-- A deal of another contact that only named the person as related was emptied with them (title, description, fields,
-- notes, proposals), and so was the B2B person another live record used. Both follow the rule of 9815: only what no
-- other live record owns or uses. Copy of the 9690 body; what changes is step 3z, in place of the link lookups.
create or replace function public.fn_lgpd_cascade_redact_contact(p_organization_id uuid, p_contact_id uuid, p_request_id uuid) returns jsonb
    language plpgsql security definer
    set search_path to 'public', 'extensions', 'pg_temp'
    as $$
declare
  v_already bool;
  v_counts jsonb := '{}'::jsonb;
  v_media_paths text[] := '{}';
  v_anon_label text;
  v_count int;
  v_variantes text[] := '{}';
  v_secao record;
  v_secoes jsonb := '{}'::jsonb;
  -- (9243)
  v_fundida_em uuid;
  v_avatar text;
  v_absorvida uuid;
  v_leads uuid[];
  v_absorvidas int := 0;
begin
  perform public.fn_service_lock(p_organization_id,p_contact_id);
  select is_anonymized, is_merged_into, avatar_storage_path
    into v_already, v_fundida_em, v_avatar
    from contacts
    where id = p_contact_id and organization_id = p_organization_id;

  if not found then
    raise exception 'contact not found' using errcode = 'P0002';
  end if;

  if v_already then
    return jsonb_build_object('already_anonymized', true, 'counts', v_counts, 'media_paths', v_media_paths);
  end if;

  -- O rótulo NÃO deriva mais do id (issue #2342): `fn_lgpd_rotulo_anonimizado`
  -- gera um sufixo OPACO (aleatório, gravado no passo 1 abaixo). Antes, o
  -- sufixo eram os 8 primeiros caracteres do uuid do contato — quem tem o
  -- banco casava `Cliente Anonimizado #7a5f0011` com a linha `7a5f0011-…` e
  -- reidentificava o titular pelo próprio rótulo (pseudonimização, não
  -- anonimização: RGPD considerando 26, LGPD art. 12 e art. 13 §4).
  v_anon_label := public.fn_lgpd_rotulo_anonimizado(p_contact_id);

  -- Seções de módulo (D8, 0485): a redação delas é do gatilho
  -- `trg_lgpd_secoes_de_modulo`, que não devolve contagem — mas a contagem é
  -- EVIDÊNCIA (vai para `cascaded_to` no audit e no retorno). Uma chave por
  -- seção declarada, com o nome da tabela, contando pela MESMA `ligacao` do
  -- gatilho ($1 = organização, $2 = contato). Conta ANTES do passo 1 (que
  -- dispara o gatilho): a seção que soltar a própria ligação seguiria contada.
  -- Sem o módulo a tabela não existe e a chave não aparece. Seção com ligação
  -- vazia não é contada: o erro nomeado (`modulo_secao_invalida`) é do gatilho.
  for v_secao in
    select tabela, ligacao from public.modulo_secoes_lgpd order by modulo, tabela
  loop
    if to_regclass(format('public.%I', v_secao.tabela)) is not null
       and btrim(v_secao.ligacao) <> '' then
      execute format('select count(*) from public.%I where (%s)', v_secao.tabela, v_secao.ligacao)
        into v_count using p_organization_id, p_contact_id;
      v_secoes := v_secoes || jsonb_build_object(v_secao.tabela, v_count);
    end if;
  end loop;

  -- (9043) As variantes do principal E dos telefones extras, lidas ANTES de
  -- apagar os extras (passo 1b): o candidato da prospecção casado pelo número
  -- extra também é da pessoa que pediu para ser esquecida.
  select coalesce(array_agg(distinct v), '{}')
    into v_variantes
    from (
      select unnest(public.fn_telefone_variantes(c.phone_number)) as v
        from contacts c
       where c.id = p_contact_id and c.organization_id = p_organization_id
      union all
      select unnest(public.fn_telefone_variantes(t.phone_number))
        from contact_phones t
       where t.contact_id = p_contact_id and t.organization_id = p_organization_id
    ) as todas;

  -- O arquivo da mensagem mora sob a organização dela: as outras formas não entram
  -- na fila (9243), como no passo 6d.
  select coalesce(array_agg(distinct media_storage_path) filter (
           where media_storage_path like p_organization_id::text || '/%'), '{}')
    into v_media_paths
    from messages
    where organization_id = p_organization_id
      and conversation_id in (
        select id from conversations
          where contact_id = p_contact_id and organization_id = p_organization_id
      );

  -- 0b. a foto de perfil (9243). A fila antes do ponteiro: sem a linha, o arquivo
  -- ficaria no bucket sem ninguém capaz de achá-lo. O caminho é estável por
  -- contato, então a linha terminal de um pedido anterior é reaberta. Só o caminho
  -- exato que o cron grava entra na fila — e, desde a 9663, o da foto que a EQUIPE
  -- enviou (`<org>/avatars/manual/<uuid>.<png|jpg>`), na mesma forma que
  -- `podeApagarAvatarManual` asserta: nome uuid puro, só sob esta organização.
  if v_avatar = p_organization_id::text || '/avatars/' || p_contact_id::text || '.jpg'
     or v_avatar ~ ('^' || p_organization_id::text
                    || '/avatars/manual/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg)$') then
    perform public.fn_fila_de_remocao_de_arquivo(p_organization_id, p_request_id, 'whatsapp-media', v_avatar);
  end if;

  -- 1. contacts (irreversible)
  update contacts set
    avatar_storage_path = null,
    avatar_updated_at = case when v_avatar is null then avatar_updated_at else now() end,
    name = v_anon_label,
    display_name = v_anon_label,
    email = null,
    phone_number = null,
    phone_type = null,
    phone_whatsapp = null,
    cpf_encrypted = null,
    cpf_hash = null,
    birthdate = null,
    is_anonymized = true,
    anonymized_at = now(),
    consent = '{}'::jsonb,
    source_metadata = '{}'::jsonb,
    tags = '{}'::text[],
    updated_at = now()
  where id = p_contact_id and organization_id = p_organization_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('contacts', v_count);

  -- 1b. contact_phones (9043) — os telefones extras, com o `lid` de cada um.
  -- Depois do passo 1: o gatilho de redação das mensagens de grupo, que roda
  -- no `update` acima, ainda precisava lê-los.
  delete from contact_phones
   where organization_id = p_organization_id and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('contact_phones', v_count);

  -- 2. conversations metadata + preview strip
  update conversations set
    metadata = '{}'::jsonb,
    last_message_preview = null,
    last_handoff_reason = null,
    updated_at = now()
  where contact_id = p_contact_id and organization_id = p_organization_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('conversations', v_count);

  -- 3. messages: redact body + null media + strip metadata (preserve status/timestamps/conversation_id)
  update messages set
    body = '[mensagem anonimizada]',
    media_url = null,
    media_mime = null,
    media_size_bytes = null,
    media_storage_path = null,
    media_derived_text = null,
    -- `external_id` guarda o TELEFONE do titular (número no inbound, id do
    -- provider no outbound) e sobrevivia legível na linha que RESTA da
    -- anonimização — a última PII viva do pedido de exclusão. Zerar não quebra
    -- nada que dependa da coluna: o unique (organization_id, external_id)
    -- trata NULL como distinto de todo NULL, a citação (`reply_to_message_id`)
    -- aponta para o id da linha e não para o `external_id`, e o eco do provider
    -- só deduplica mensagem ainda em voo — pedido de exclusão não manda nada.
    external_id = null,
    metadata = '{}'::jsonb,
    updated_at = now()
  where organization_id = p_organization_id
    and conversation_id in (
      select id from conversations
        where contact_id = p_contact_id and organization_id = p_organization_id
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('messages', v_count);

  -- 3z. The person's own deals, and the ones without an owner that name no other live contact: the rule of 9815
  -- (`fn_lgpd_ids_das_fichas`), whose trigger empties at COMMIT whatever this pass does not count.
  v_leads := array(
    select id from crm_leads where organization_id = p_organization_id and contact_id = p_contact_id
    union
    select l.id from crm_lead_links k join crm_leads l on l.organization_id = k.organization_id and l.id = k.lead_id
     where k.organization_id = p_organization_id and k.target_kind = 'contact' and k.target_id = p_contact_id
       and l.contact_id is null
       and not exists (select 1 from crm_lead_links k2
                         join contacts o on o.organization_id = k2.organization_id and o.id = k2.target_id
                        where k2.organization_id = p_organization_id and k2.lead_id = l.id and k2.target_kind = 'contact'
                          and o.id <> p_contact_id and not o.is_anonymized));

  -- 4. crm_lead_activities — strip payload, metadata E reason (migration 0071).
  update crm_lead_activities set
    payload = '{}'::jsonb,
    metadata = '{}'::jsonb,
    reason = null
  where organization_id = p_organization_id
    and (
      contact_id = p_contact_id
      or lead_id = any (v_leads)
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('activities', v_count);

  -- 5. crm_leads — strip title/description/custom_fields/source_metadata/tags but PRESERVE pipeline/stage/value
  update crm_leads set
    title = v_anon_label,
    description = null,
    custom_fields = '{}'::jsonb,
    source_metadata = '{}'::jsonb,
    tags = '{}'::text[],
    updated_at = now()
  where organization_id = p_organization_id
    and id = any (v_leads);
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('leads', v_count);
  -- 5a. crm_lead_attachments (9243) — dos mesmos negócios: o arquivo vai para a fila e
  -- a linha sai. O negócio de outro titular mantém os anexos, contados em
  -- `crm_lead_attachments_mantidos`. `crm_lead_attachments_storage_path_check` prende
  -- o caminho à organização e ao negócio da linha, então aqui não há outra forma a
  -- conferir.
  perform public.fn_fila_de_remocao_de_arquivo(p_organization_id, p_request_id, 'internal-media', a.storage_path)
    from crm_lead_attachments a
   where a.organization_id = p_organization_id
     and a.lead_id = any (v_leads);
  delete from crm_lead_attachments a
   where a.organization_id = p_organization_id
     and a.lead_id = any (v_leads);
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('crm_lead_attachments', v_count);
  select count(distinct a.id) into v_count
    from crm_lead_attachments a
    join crm_lead_links k on k.lead_id = a.lead_id and k.organization_id = a.organization_id
   where a.organization_id = p_organization_id
     and k.target_kind = 'contact'
     and k.target_id = p_contact_id;
  v_counts := v_counts || jsonb_build_object('crm_lead_attachments_mantidos', v_count);

  -- 5b. lead_field_proposals (0772, #3316) — a proposta de campo que a IA leu
  -- num DOCUMENTO (voucher, bilhete, apólice). `trecho` é o texto do documento
  -- sobre a PESSOA e os dois valores são o dado que a IA extraiu: o MESMO
  -- tratamento do `custom_fields` do próprio negócio (passo 5) — campo, status
  -- e decisão PERMANECEM (a fila continua explicável), o conteúdo identificável
  -- sai. Nos mesmos negócios dos passos 4 e 5.
  -- Gate: tests/invariants/cascata-lgpd-nao-encolhe.test.ts (catraca da lista).
  update lead_field_proposals set
    trecho = v_anon_label,
    valor_proposto = null,
    valor_anterior = null,
    motivo_recusa = null,
    updated_at = now()
  where organization_id = p_organization_id
    and lead_id = any (v_leads)
    -- Redação IDEMPOTENTE: a segunda anonimização não deve contar linha de novo
    -- (o `already_anonymized` já barra, mas a condição também protege o rerun
    -- parcial que a 0414 permite).
    and (trecho is distinct from v_anon_label
         or valor_proposto is not null
         or valor_anterior is not null
         or motivo_recusa is not null);
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('lead_field_proposals', v_count);

  -- 6. orders — PRESERVE values + status + timestamps. Strip personal fields from payload jsonb
  --    and replace customer_external_id with null (FK-safe; soft de-link). Keep contact_id null.
  update orders set
    payload = (coalesce(payload, '{}'::jsonb))
      - 'customer'
      - 'customer_name'
      - 'customer_email'
      - 'customer_phone'
      - 'shipping_address'
      - 'billing_address'
      - 'contact_identification',
    customer_external_id = null,
    contact_id = null,
    is_anonymized = true,
    updated_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('orders', v_count);

  -- 6b. crm_proposals (migration 0477, #1504) — PRESERVA número, valores,
  -- itens, datas e status; redige só o que identifica a PESSOA. Ver o
  -- cabeçalho desta migration para o porquê de cada coluna.
  -- O PDF que o cliente recebeu (bucket `propostas`, `<org>/<proposta>.pdf`)
  -- tem o nome dele impresso: redigir as colunas e deixar o arquivo seria
  -- anonimizar a linha e manter o documento. Vai para a mesma fila de expurgo
  -- da mídia (passo 7), com o bucket CERTO — a mensagem que levou o PDF
  -- aponta para o mesmo caminho, mas o passo 7 só enfileira `whatsapp-media`.
  -- Lido ANTES de o passo seguinte zerar `pdf_path`.
  insert into storage_redaction_queue (organization_id, request_id, bucket, object_path)
  select p_organization_id, p_request_id, 'propostas', pdf_path
    from crm_proposals
   where organization_id = p_organization_id
     and contact_id = p_contact_id
     and pdf_path is not null and length(pdf_path) > 0
     -- só arquivo DESTA organização: o expurgo nunca alcança o PDF de outra
     and pdf_path like p_organization_id::text || '/%'
  on conflict (bucket, object_path) do nothing;
  update crm_proposals set
    destinatario_nome = v_anon_label,
    briefing_json = '{}'::jsonb,
    resumo_comercial = null,
    -- o texto do documento como foi montado e como foi editado à mão: é o
    -- conteúdo do PDF, com o mesmo nome dentro.
    rendered_snapshot = null,
    secoes_editadas = null,
    pdf_path = null,
    updated_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('crm_proposals', v_count);

  -- CAMPANHAS: o que foi DITO à pessoa e o endereço para onde foi.
  update campaign_recipients set
    rendered_body = null,
    recipient_address = null,
    variables = '{}'::jsonb,
    last_error_detail = null,
    updated_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('campaign_recipients', v_count);

  -- LISTA DE EXCLUSÃO: solta o vínculo e apaga a cauda do telefone.
  update campaign_suppressions set
    address_tail = null,
    reason = null,
    contact_id = null
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('campaign_suppressions', v_count);

  -- 6c. sales — a comanda SAIU desta cascata (PR #1907, item 1).
  -- Este passo alterava a comanda pelo NOME, e as cinco tabelas da comanda
  -- saíram do baseline para nascerem só na instalação do módulo (ADR-0002
  -- D2/D3): sem o módulo a tabela não existe e a alteração abortava a
  -- ANONIMIZAÇÃO INTEIRA com `relation "sales" does not exist` — 68
  -- ocorrências no CI do #1907 — além de violar a D8 (migration 0485), que
  -- proíbe o núcleo nomear tabela de módulo. A redação da comanda acontece
  -- agora pela SEÇÃO declarada `financeiro/sales` em `modulo_secoes_lgpd`,
  -- que `trg_lgpd_secoes_de_modulo` aplica nos DOIS caminhos de anonimização
  -- (a cascata e a virada `is_anonymized` de `fn_lgpd_anonymize_contact`) —
  -- e pula, sem erro, onde o módulo não está instalado (`to_regclass`), que é
  -- exatamente o contrato.
  -- 6d. conversation_notes (migration 0483, F3 da #1863) — a nota interna é
  -- texto escrito SOBRE a pessoa durante o atendimento, e o anexo dela é mídia
  -- ancorada na conversa: os dois entram no alcance do titular. A 0477 já
  -- mostrou o desenho (arquivo vai para a fila ANTES de a coluna ser zerada).
  -- O bucket é `internal-media`, e não o do passo 7: a nota nunca sobe no
  -- `whatsapp-media` (é o bucket do canal do CLIENTE), e enfileirar o caminho
  -- num bucket onde ele não está deixaria a remoção apontando para o nada —
  -- a mesma falha de não ter anonimizado, um endereço mais para a direita.
  -- Por isso os caminhos de nota também NÃO entram em `v_media_paths`: essa
  -- lista só existe para o passo 7, que enfileira `whatsapp-media`.
  insert into storage_redaction_queue (organization_id, request_id, bucket, object_path)
  select p_organization_id, p_request_id, 'internal-media', n.media_storage_path
    from conversation_notes n
   where n.organization_id = p_organization_id
     and n.conversation_id in (
       select id from conversations
        where contact_id = p_contact_id and organization_id = p_organization_id
     )
     and n.media_storage_path is not null and length(n.media_storage_path) > 0
     and n.media_storage_path like p_organization_id::text || '/%'
  on conflict (bucket, object_path) do nothing;
  update conversation_notes set
    body = '[nota interna anonimizada]',
    media_storage_path = null,
    media_mime = null,
    media_size_bytes = null
  where organization_id = p_organization_id
    and conversation_id in (
      select id from conversations
       where contact_id = p_contact_id and organization_id = p_organization_id
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('conversation_notes', v_count);

  -- 7. enqueue media for async deletion (idempotent via unique (bucket, object_path))
  if array_length(v_media_paths, 1) > 0 then
    insert into storage_redaction_queue (organization_id, request_id, bucket, object_path)
    select p_organization_id, p_request_id, 'whatsapp-media', path
      from unnest(v_media_paths) as path
      where path is not null and length(path) > 0
    on conflict (bucket, object_path) do nothing;
  end if;

  -- 7b. voice_calls — o TELEFONE e a TRANSCRIÇÃO de quem falou ao telefone
  -- (migrations 0235 e 0348). A 0348 acrescentou `transcript = null`: a
  -- transcrição é o que a pessoa DISSE em voz, com nome e endereço dentro, e
  -- sobrevivia à anonimização ligada ao `contact_id`. Uma redefinição
  -- posterior partiu de uma cópia sem esta linha e a desfez (issue #6031);
  -- o teste `tests/invariants/lgpd-transcricao-da-ligacao-some.test.ts` lê o
  -- corpo INSTALADO e reprova quem perder a linha de novo.
  update voice_calls set
    transcript = null,
    peer_phone = v_anon_label,
    owner_user_id = null,
    created_by = null,
    updated_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('voice_calls', v_count);

  update prospecting_candidates set suppression_salt = gen_random_bytes(32)
  where organization_id = p_organization_id
    and (contact_id = p_contact_id
         or (phone is not null
             and regexp_replace(phone, '\D', '', 'g') = any (v_variantes)))
    and suppression_salt is null;
  update prospecting_candidates set
    suppression_place = hmac(convert_to(place_id, 'UTF8'), suppression_salt, 'sha256'),
    suppression_phone = case when phone is null then null
      else hmac(convert_to(phone, 'UTF8'), suppression_salt, 'sha256') end,
    place_id = 'redacted:' || id::text,
    phone = null,
    data = jsonb_build_object('key', 'redacted:' || id::text,
      'name', v_anon_label, 'phone', null, 'website', null,
      'category', null, 'address', null, 'maps_url', null,
      'rating', null, 'reviews', null, 'emails', '[]'::jsonb, 'socials', '[]'::jsonb),
    status = 'skipped', service_boundary = null, error = null, updated_at = now()
  where organization_id = p_organization_id
    and (contact_id = p_contact_id
         or (phone is not null
             and regexp_replace(phone, '\D', '', 'g') = any (v_variantes)));
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('prospecting_candidates', v_count);

  -- agent_cases — o que a IA escreveu SOBRE a pessoa quando travou (migration 0280).
  update agent_cases set
    title = v_anon_label,
    summary = '[resumo anonimizado]',
    blocker = '[bloqueio anonimizado]',
    context_snapshot = '{}'::jsonb
  where organization_id = p_organization_id
    and conversation_id in (
      select id from conversations
        where contact_id = p_contact_id and organization_id = p_organization_id
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('agent_cases', v_count);

  -- agent_case_events — a linha do tempo do caso (migration 0280).
  update agent_case_events set
    body = null,
    metadata = '{}'::jsonb
  where organization_id = p_organization_id
    and case_id in (
      select id from agent_cases
        where organization_id = p_organization_id
          and conversation_id in (
            select id from conversations
              where contact_id = p_contact_id and organization_id = p_organization_id
          )
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('agent_case_events', v_count);

  -- demandas — o assunto do pedido (migration 0280).
  update demandas set
    assunto = null
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('demandas', v_count);

  -- agent_inbox_items — o aviso que leva o texto do caso para a Central (migration 0280/0292).
  update agent_inbox_items set
    status = 'resolved',
    resolved_at = now(),
    body = 'Contato anonimizado.',
    ref_id = null
  where organization_id = p_organization_id
    and kind in ('handoff', 'case_stale', 'aviso_de_caso_nao_entregue')
    and (
      (ref_kind = 'contact' and ref_id = p_contact_id)
      or (ref_kind = 'conversation' and ref_id in (
            select id from conversations
              where contact_id = p_contact_id and organization_id = p_organization_id
          ))
      or (ref_kind = 'agent_case' and ref_id in (
            select id from agent_cases
              where organization_id = p_organization_id
                and conversation_id in (
                  select id from conversations
                    where contact_id = p_contact_id and organization_id = p_organization_id
                )
          ))
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('agent_inbox_items', v_count);

  -- agent_case_chat_messages — a consulta interna da equipe à IA SOBRE o caso (migration 0281).
  update agent_case_chat_messages set
    body = null,
    redacted_at = now()
  where organization_id = p_organization_id
    and contact_id = p_contact_id
    and redacted_at is null;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('agent_case_chat_messages', v_count);

  -- passagens_de_atendimento — o BRIEFING é sobre a pessoa (migration 0291).
  update passagens_de_atendimento set
    body       = v_anon_label,
    title      = null,
    notes      = null,
    content    = null,
    tentativas = '[]'::jsonb
  where organization_id = p_organization_id and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('passagens_de_atendimento', v_count);

  -- entregas_de_aviso_de_caso — o registro do aviso ao suporte (migration 0292).
  update entregas_de_aviso_de_caso set
    erro_detalhe = null
  where organization_id = p_organization_id
    and case_id in (
      select id from agent_cases
        where organization_id = p_organization_id
          and conversation_id in (
            select id from conversations
              where contact_id = p_contact_id and organization_id = p_organization_id
          )
    );
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('entregas_de_aviso_de_caso', v_count);

  -- channel_session_groups.subject — o NOME do grupo, e a FK contact_id aponta
  -- para o placeholder do grupo (contacts.kind = 'whatsapp_group'), nunca para
  -- o titular real sendo anonimizado neste caminho — mas a FK para contacts e o
  -- nome da coluna casam o padrão automático do escopo (migration 0482), e
  -- nulificar não perde nada operacional: número, conversa e liga/desliga ficam.
  update public.channel_session_groups set
    subject = null
  where organization_id = p_organization_id
    and contact_id = p_contact_id;
  get diagnostics v_count = row_count;
  v_counts := v_counts || jsonb_build_object('channel_session_groups', v_count);

  -- 7z. as contagens das seções de módulo (calculadas antes do passo 1); o
  --     núcleo vence numa colisão de nome.
  v_counts := v_secoes || v_counts;

  -- 7y. as fichas fundidas nesta (9243), pela mesma função: mesmas regras, a marca
  -- de cada telefone delas e a própria linha de auditoria. A mais funda primeiro:
  -- quando a de cima é chamada, as de baixo já viraram, e a recursão não acompanha
  -- o comprimento da corrente. `cycle` encerra ponteiro em círculo. Só conta a fusão
  -- com data: todo caminho que funde grava `merged_at` junto com o ponteiro.
  for v_absorvida in
    with recursive alcance (id, profundidade) as (
      select c.id, 1 from contacts c
       where c.organization_id = p_organization_id and c.is_merged_into = p_contact_id
         and c.merged_at is not null
      union all
      select f.id, a.profundidade + 1
        from contacts f
        join alcance a on f.is_merged_into = a.id
       where f.organization_id = p_organization_id
         and f.merged_at is not null
    ) cycle id set em_ciclo using caminho
    select a.id
      from alcance a
      join contacts c on c.id = a.id
     where not a.em_ciclo and not c.is_anonymized
     group by a.id
     order by max(a.profundidade) desc, a.id
  loop
    perform public.fn_lgpd_cascade_redact_contact(p_organization_id, v_absorvida, p_request_id);
    v_absorvidas := v_absorvidas + 1;
  end loop;
  v_counts := v_counts || jsonb_build_object('fichas_absorvidas', v_absorvidas);

  -- 8. dense audit row
  insert into api_audit_log (organization_id, action, actor_user_id, resource_type, resource_id, metadata, bypassed_rls)
  values (
    p_organization_id,
    'lgpd.redact_executed',
    auth.uid(),
    'contact',
    p_contact_id,
    jsonb_build_object(
      'cascaded_to', v_counts,
      'media_queued', coalesce(array_length(v_media_paths, 1), 0),
      'request_id', p_request_id,
      'ficha_de_origem', v_fundida_em
    ),
    true
  );

  return jsonb_build_object(
    'already_anonymized', false,
    'counts', v_counts,
    'media_paths', v_media_paths
  );
end;
$$;
revoke all on function public.fn_lgpd_cascade_redact_contact(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_lgpd_cascade_redact_contact(uuid, uuid, uuid) to service_role;

create or replace function public.fn_redigir_b2b_do_contato_anonimizado()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_de_outro boolean := exists (select 1 from public.contacts o
                                 where o.organization_id = new.organization_id and o.person_id = new.person_id
                                   and o.id <> new.id and not o.is_anonymized);
begin
  update public.import_rows
     set raw_data = '{}'::jsonb,
         normalized_data = '{}'::jsonb,
         error = null,
         person_id = case when v_de_outro then null else person_id end
   where organization_id = new.organization_id
     and (contact_id = new.id
          or (not v_de_outro and person_id = new.person_id));

  if v_de_outro then
    -- The person keeps the name another record needs; this record stops pointing to it.
    update public.contacts set person_id = null
     where organization_id = new.organization_id and id = new.id;
  elsif new.person_id is not null then
    update public.people
       set full_name = 'Pessoa anonimizada #' || substring(new.person_id::text from 1 for 8),
           normalized_name = null,
           email = null,
           notes = null
     where organization_id = new.organization_id
       and id = new.person_id;

    update public.company_people
       set job_title = null,
           department = null,
           notes = null
     where organization_id = new.organization_id
       and person_id = new.person_id;
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_redigir_b2b_do_contato_anonimizado() from public, anon, authenticated;

-- The inbox counts. Same signature, same grants, same answer: whoever reads every contact of the company gets the personal ones in
-- one go, and the command is worked out once per distinct combination of what it reads from the row, not once per conversation.
-- Compiling the query (JIT, on by default) takes ten times as long as running it.
-- A column comando_da_conversa() starts reading has to join `chave` (tests/invariants/contagens-em-conta-grande.test.ts).
CREATE OR REPLACE FUNCTION public.fn_inbox_contagens(p_org uuid, p_canal uuid DEFAULT NULL::uuid, p_setor uuid DEFAULT NULL::uuid, p_atendente uuid DEFAULT NULL::uuid, p_so_nao_lidas boolean DEFAULT false, p_usuario uuid DEFAULT NULL::uuid, p_participadas uuid[] DEFAULT '{}'::uuid[], p_comandos text[] DEFAULT '{}'::text[], p_prefiltro boolean DEFAULT true, p_encerrados text[] DEFAULT '{closed,archived,resolved}'::text[], p_terminais text[] DEFAULT '{closed,archived}'::text[], p_desativados uuid[] DEFAULT '{}'::uuid[], p_setores uuid[] DEFAULT '{}'::uuid[], p_teto integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
 SET jit TO 'off'
AS $function$
with eu as materialized (
  -- Who reads every contact of the company finds the personal ones in one go. The others see few conversations:
  -- for them, and for whoever is not a member, the computed fields keep answering row by row.
  select current_setting('role') in ('none', 'service_role') or public.fn_is_platform_admin()
      or (exists (select 1 from public.user_organizations u
                   where u.user_id = auth.uid() and u.organization_id = p_org and u.revoked_at is null)
          and exists (select 1 from public.fn_contact_scope() s where s.organization_id = p_org and s.org_wide_read)) as ve_tudo
), pessoais as materialized (
  select k.id, k.personal_owner_user_id from public.contacts k where k.organization_id = p_org and k.is_personal and (select e.ve_tudo from eu e)
), canais as materialized (
  -- Channels where the answer does not depend on the contact (no test list before go-live).
  select s.id from public.channel_sessions s
   where s.organization_id = p_org
     and not (coalesce(s.metadata ->> 'ai_gate', '') = 'allowlist'
              and coalesce(s.metadata ->> 'ai_gate_mode', '') = 'pre_go_live')
), linhas as materialized (
  select
    c.id,
    c.status,
    c.assigned_to_user_id,
    c.sector_id,
    coalesce(case when eu.ve_tudo then k.personal_owner_user_id
                  else public.contato_dono_pessoal(c) end = p_usuario, false) as pessoal_proprio,
    case when eu.ve_tudo then k.id is not null
         else coalesce(public.contato_pessoal(c), false) end as pessoal_excluida,
    p.pref_ok,
    (p_atendente is null or c.assigned_to_user_id = p_atendente) as do_atendente,
    (p_setor is null or c.sector_id = p_setor) as do_setor,
    -- Everything comando_da_conversa() reads from the row: conversations that agree on it share the answer.
    case when p.pref_ok then concat_ws('|', c.status, c.assigned_to_user_id is not null,
      coalesce(c.bot_silenced_until > now(), false), coalesce(c.contato_trava_humano, false), coalesce(c.is_group, false),
      coalesce(c.channel_session_id::text, '-'),
      case when c.channel_session_id in (select id from canais) then '-' else c.contact_id::text end) end as chave,
    (p_usuario is not null and c.assigned_to_user_id = p_usuario)
      or c.id = any(p_participadas) as minha
  from public.conversations c
  cross join eu
  left join pessoais k on k.id = c.contact_id
  cross join lateral (select (not p_prefiltro
      or (c.assigned_to_user_id is null and not (c.status = any(p_encerrados)))) as pref_ok) p
  where c.organization_id = p_org
    and (p_canal is null or c.channel_session_id = p_canal)
    and (not p_so_nao_lidas or c.unread_count_for_assignee > 0)
    and (coalesce(array_length(p_desativados, 1), 0) = 0
         or not (c.channel_session_id = any(p_desativados)))
), comandos as materialized (
  select r.chave, public.comando_da_conversa(v) as comando
    from (select distinct on (l.chave) l.chave, l.id from linhas l where l.chave is not null order by l.chave) r
    join public.conversations v on v.id = r.id
), base as materialized (
  select l.*, m.comando from linhas l left join comandos m on m.chave = l.chave
), agregado as (
  select
    grouping(b.sector_id) = 1 as total,
    b.sector_id,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente and b.pref_ok
                       and b.comando = any(p_comandos)) as n_fila,
    -- O mapa por fila não herda o setor da URL (o `semOFiltroDaTela` de antes).
    count(*) filter (where not b.pessoal_excluida and b.do_atendente and b.pref_ok
                       and b.comando = any(p_comandos)) as n_fila_mapa,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente and b.pref_ok
                       and b.comando = 'automatico') as n_automatico,
    -- "Minhas" IGNORA o atendente escolhido pelo gerente: a lista da aba pede
    -- `assigned_to=me`, que vence a escolha (mesma regra de antes).
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.minha
                       and not (b.status = any(p_terminais))) as n_mine,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente
                       and b.status <> 'archived') as n_all,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente
                       and b.status = 'closed') as n_closed,
    count(*) filter (where not b.pessoal_excluida and b.do_setor and b.do_atendente
                       and b.status = 'archived') as n_archived,
    count(*) filter (where b.pessoal_proprio and b.do_setor and b.do_atendente) as n_pessoal
  from base b
  group by grouping sets ((), (b.sector_id))
), totais as (
  select
    coalesce(max(n_fila) filter (where total), 0) as n_fila,
    coalesce(max(n_automatico) filter (where total), 0) as n_automatico,
    coalesce(max(n_mine) filter (where total), 0) as n_mine,
    coalesce(max(n_all) filter (where total), 0) as n_all,
    coalesce(max(n_closed) filter (where total), 0) as n_closed,
    coalesce(max(n_archived) filter (where total), 0) as n_archived,
    coalesce(max(n_pessoal) filter (where total), 0) as n_pessoal,
    -- O grupo com `sector_id is null` é o das conversas sem fila: não é uma fila.
    coalesce(jsonb_object_agg(sector_id, n_fila_mapa)
               filter (where not total and sector_id is not null), '{}'::jsonb) as mapa
  from agregado
)
select jsonb_build_object(
  'fila', t.n_fila,
  'automatico', t.n_automatico,
  'mine', t.n_mine,
  'all', t.n_all,
  'closed', least(t.n_closed, greatest(p_teto - 1, 0)),
  'closed_truncada', t.n_closed >= p_teto,
  'archived', least(t.n_archived, greatest(p_teto - 1, 0)),
  'archived_truncada', t.n_archived >= p_teto,
  'pessoal', t.n_pessoal,
  -- Toda fila da organização aparece, inclusive com zero: o seletor mostra o
  -- número ao lado do nome, e chave ausente viraria `undefined` na tela.
  'por_fila', coalesce(pf.por_fila, '{}'::jsonb)
)
from totais t
cross join lateral (
  select jsonb_object_agg(s, coalesce((t.mapa ->> s::text)::int, 0)) as por_fila
  from unnest(p_setores) as s
) pf;
$function$;

-- «Clear data» on a large account. History that belongs only to the contact goes with it. The rows are found by contact alone, behind
-- a barrier: right after the deals are deleted the statistics still say no activity lacks a deal, and the planner would read the whole
-- company for each contact.
create or replace function public.fn_contato_apaga_historico_sem_negocio()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  with do_contato as materialized (
    select a.id, a.lead_id, a.organization_id from public.crm_lead_activities a where a.contact_id = old.id
  )
  delete from public.crm_lead_activities a using do_contato h
   where a.id = h.id and h.lead_id is null and h.organization_id = old.organization_id;
  return old;
end;
$$;
-- Finding the end of each batch of messages (lib/settings/apagar-dados-operacionais.ts, in order of id) reads the whole table without it.
create index if not exists messages_org_id_idx on public.messages (organization_id, id);

-- Deleting a company. The function of 0614 with three things more: it asks about the live subscription before anything goes, takes a
-- large company in batches (`concluida: false` means «call me again»), and writes in the tombstone what was there at the start.
create or replace function public.fn_excluir_organizacao(
  p_org uuid,
  p_actor uuid,
  p_confirmacao text,
  p_motivo text,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $f$
declare
  v_org record;
  v_membros uuid[];
  v_removiveis uuid[];
  v_contagens jsonb;
  v_lgpd jsonb;
  v_suporte jsonb;
  v_auditoria jsonb;
  v_inventario jsonb;
  v_tabela regclass;
  v_sobra bigint;
  v_comeco jsonb;
  v_raizes constant text[] := array['messages', 'conversations', 'calendar_appointments', 'orders', 'crm_proposals', 'crm_tasks',
    'vendas_registradas', 'pagamento_recebimentos', 'webhook_lead_captures', 'voice_calls', 'crm_leads', 'contacts',
    'import_batches', 'people', 'companies', 'webhook_events_log'];
  v_nome text;
  v_grande boolean := false;
  v_lote int;
  v_t0 timestamptz;
  v_ate constant timestamptz := clock_timestamp() + interval '2 seconds';
begin
  if auth.uid() is not null then
    raise exception 'organizacao_exclusao_so_pelo_servidor' using errcode = '42501';
  end if;
  if p_motivo is null or length(btrim(p_motivo)) < 10 then
    raise exception 'organizacao_exclusao_sem_motivo' using errcode = '22023';
  end if;

  select id, slug, display_name, legal_name, cnpj, status, suspended_kind, suspended_at, created_at
    into v_org
    from public.organizations
   where id = p_org
   for update;
  if not found then
    raise exception 'organizacao_inexistente' using errcode = 'PT404';
  end if;
  if v_org.status <> 'suspended' then
    raise exception 'organizacao_nao_suspensa' using errcode = 'PT409';
  end if;
  if coalesce(v_org.suspended_kind, 'administrativa') = 'cobranca'
     or exists (select 1 from public.event_log e
                 where e.organization_id = p_org
                   and e.event_type = 'tenant.suspended'
                   and e.payload->>'kind' = 'cobranca'
                   and e.created_at >= v_org.suspended_at) then
    raise exception 'organizacao_com_cobranca_pendente' using errcode = 'PT409';
  end if;
  if p_confirmacao is distinct from v_org.slug then
    raise exception 'organizacao_confirmacao_divergente' using errcode = '22023';
  end if;

  select coalesce(array_agg(user_id), '{}') into v_membros
    from public.user_organizations where organization_id = p_org;

  if exists (select 1 from public.cobranca_assinaturas a
              where a.organization_id = p_org and a.provedor is not null
                and (a.assinaturas_vivas > 1 or (a.assinaturas_vivas = 1 and not a.cancela_no_fim))) then
    -- The trigger on organizations refuses this too, but only at the end: nothing may be gone by then.
    raise exception 'organizacao_com_assinatura_viva' using errcode = 'PT409';
  end if;

  -- What an unfinished deletion of this same suspension had counted before it took anything.
  select metadata into v_comeco from public.api_audit_log
   where resource_type = 'organization' and resource_id = p_org and action = 'organization.deletion_started'
     and created_at >= coalesce(v_org.suspended_at, v_org.created_at)
   order by created_at desc limit 1;

  if v_comeco is null then
  select jsonb_build_object(
    'membros', coalesce(array_length(v_membros, 1), 0),
    'contatos', (select count(*) from public.contacts where organization_id = p_org),
    'conversas', (select count(*) from public.conversations where organization_id = p_org),
    'mensagens', (select count(*) from public.messages where organization_id = p_org),
    'leads', (select count(*) from public.crm_leads where organization_id = p_org),
    'canais', (select count(*) from public.channel_sessions where organization_id = p_org)
  ) into v_contagens;
  end if;

  -- O que a LGPD exige guardar e o cascade apagaria: o atendimento a titular
  -- (tipo, situação, prazos). Sem conteúdo nem contato — só a prova de que o
  -- pedido existiu e como terminou.
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'tipo', request_type, 'escopo', scope, 'origem', source,
           'situacao', status, 'recebido_em', received_at, 'prazo', due_at,
           'concluido_em', completed_at) order by received_at), '[]'::jsonb)
    into v_lgpd
    from public.lgpd_requests where organization_id = p_org;

  -- Quem da plataforma entrou nesta organização: o registro some com o cascade.
  select coalesce(jsonb_agg(jsonb_build_object(
           'ator', actor_user_id, 'modo', access_mode,
           'inicio', created_at, 'fim', ended_at) order by created_at), '[]'::jsonb)
    into v_suporte
    from public.platform_support_sessions where organization_id = p_org;

  -- O que o app vai desligar lá fora, sem credencial: é a memória da retomada.
  select jsonb_build_object(
           'canais', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'id', id, 'provider', provider,
                      'waha_session_name', waha_session_name,
                      'meta_phone_number_id', meta_phone_number_id,
                      'wacalls_session_id', wacalls_session_id,
                      'archived_at', archived_at) order by id)
               from public.channel_sessions where organization_id = p_org), '[]'::jsonb),
           'nuvemshop_store_id', (
             select store_metadata->>'store_id' from public.tenant_integrations
              where organization_id = p_org and provider = 'nuvemshop' limit 1))
    into v_inventario;

  -- A trilha que vai perder a org no SET NULL: quantas linhas e de quando.
  select jsonb_build_object('linhas', count(*), 'primeira_em', min(created_at),
                            'ultima_em', max(created_at))
    into v_auditoria
    from public.api_audit_log where organization_id = p_org;
  v_contagens := coalesce(v_comeco -> 'contagens', v_contagens);
  v_auditoria := coalesce(v_comeco -> 'auditoria', v_auditoria);

  -- A large company does not fit in the 8 s of a call, and a call cut short took nothing: its rows go in batches, each call
  -- keeps what it did, and the caller asks again. A company with less than 500 of everything goes whole, at the end, as before.
  foreach v_nome in array v_raizes loop
    if not v_grande then
      execute format('select exists (select 1 from public.%I where organization_id = $1 offset 500)', v_nome) into v_grande using p_org;
    end if;
  end loop;
  foreach v_nome in array case when v_grande then v_raizes else '{}'::text[] end || array(
    -- Whatever else grew, modules included, as long as no delete rule and no other table stands in the way.
    select c.relname::text from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and pg_has_role(c.relowner, 'usage') and c.relname <> all (v_raizes || '{lgpd_requests}'::text[])
       and exists (select 1 from pg_constraint k where k.conrelid = c.oid and k.confrelid = 'public.organizations'::regclass
                      and k.conkey = array[a.attnum] and k.confdeltype = 'c')
       and exists (select 1 from pg_index i where i.indrelid = c.oid and i.indkey[0] = a.attnum and i.indpred is null)
       and not exists (select 1 from pg_trigger g where g.tgrelid = c.oid and not g.tgisinternal and g.tgtype & 8 = 8)
       and not exists (select 1 from pg_constraint k where k.confrelid = c.oid and k.contype = 'f' and k.confdeltype in ('a', 'r'))
     order by 1) || '{api_audit_log}'::text[]
  loop
    if v_nome <> all (v_raizes) then
      execute format('select exists (select 1 from public.%I where organization_id = $1 offset 500)', v_nome) into v_grande using p_org;
      continue when not v_grande;
    end if;
    v_lote := 200;
    loop
      v_t0 := clock_timestamp();
      -- The audit trail stays and loses the company, as it does when the company goes.
      execute format(case v_nome when 'api_audit_log' then 'update public.%I set organization_id = null' else 'delete from public.%I' end
        || ' where ctid = any (array(select ctid from public.%1$I where organization_id = $1 limit $2))', v_nome) using p_org, v_lote;
      get diagnostics v_sobra = row_count;
      exit when v_sobra = 0;
      if clock_timestamp() > v_ate then
        if v_comeco is null then
          insert into public.api_audit_log (organization_id, actor_user_id, acting_as_platform_admin, action, resource_type, resource_id,
                                            request_id, bypassed_rls, metadata)
          values (null, p_actor, true, 'organization.deletion_started', 'organization', p_org, p_request_id, true,
                  jsonb_build_object('slug', v_org.slug, 'motivo', btrim(p_motivo), 'contagens', v_contagens, 'auditoria', v_auditoria));
        end if;
        return jsonb_build_object('concluida', false);
      end if;
      -- As many as this server does in about half a second.
      v_lote := least(5000, greatest(20, case when clock_timestamp() - v_t0 < interval '0.3 seconds' then v_lote * 2 else v_lote / 2 end));
    end loop;
  end loop;

  -- A lápide: `organization_id` nulo de propósito (a linha sobrevive à
  -- exclusão sem depender do SET NULL), `resource_id` = a organização.
  insert into public.api_audit_log
    (organization_id, actor_user_id, acting_as_platform_admin, action,
     resource_type, resource_id, request_id, bypassed_rls, metadata)
  values
    (null, p_actor, true, 'organization.deleted', 'organization', p_org,
     p_request_id, true,
     jsonb_build_object(
       'slug', v_org.slug, 'display_name', v_org.display_name,
       'legal_name', v_org.legal_name, 'cnpj', v_org.cnpj,
       'criada_em', v_org.created_at, 'motivo', btrim(p_motivo),
       'suspended_kind', coalesce(v_org.suspended_kind, 'administrativa'),
       'contagens', v_contagens, 'lgpd_requests', v_lgpd,
       'acompanhamentos_de_suporte', v_suporte,
       'membros', to_jsonb(v_membros), 'auditoria', v_auditoria,
       'inventario_externo', v_inventario));

  -- R1: tira o caminho agente → lead → event_log da cascata.
  delete from public.crm_leads where organization_id = p_org;

  -- Sem FK para organizations: sairia órfã com o corpo cru dos webhooks.
  delete from public.webhook_events_log
   where organization_id = p_org
      or channel_session_id in (select id from public.channel_sessions where organization_id = p_org);

  delete from public.organizations where id = p_org;

  -- Conferência: nenhuma tabela pode guardar linha desta organização — vale
  -- também para as tabelas que módulos criam em runtime (ADR-0002).
  for v_tabela in
    select a.attrelid::regclass
      from pg_attribute a
      join pg_class c on c.oid = a.attrelid and c.relkind = 'r'
      join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
     where a.attname = 'organization_id' and not a.attisdropped
  loop
    execute format('select count(*) from %s where organization_id = $1', v_tabela)
      into v_sobra using p_org;
    if v_sobra > 0 then
      raise exception 'organizacao_exclusao_incompleta: % linha(s) em %', v_sobra, v_tabela
        using errcode = 'P0001';
    end if;
  end loop;

  -- Logins que pertenciam SÓ a esta organização (régua em fn_logins_sem_vinculo).
  v_removiveis := public.fn_logins_sem_vinculo(v_membros);

  return jsonb_build_object(
    'organizacao', p_org,
    'slug', v_org.slug,
    'contagens', v_contagens,
    'membros', to_jsonb(v_membros),
    'usuarios_removiveis', to_jsonb(v_removiveis));
end;
$f$;

-- What a deletion has started to take does not come back: the company may not return to work without half of its records.
create or replace function public.fn_empresa_a_ser_excluida_nao_volta()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.api_audit_log where resource_type = 'organization' and resource_id = old.id
              and action = 'organization.deletion_started' and created_at >= coalesce(old.suspended_at, old.created_at)) then
    raise exception 'organizacao_em_exclusao' using errcode = 'PT409';
  end if;
  return new;
end;
$$;
revoke all on function public.fn_empresa_a_ser_excluida_nao_volta() from public, anon, authenticated, service_role;
drop trigger if exists trg_empresa_a_ser_excluida_nao_volta on public.organizations;
create trigger trg_empresa_a_ser_excluida_nao_volta
  before update of status on public.organizations
  for each row when (old.status = 'suspended' and new.status is distinct from old.status)
  execute function public.fn_empresa_a_ser_excluida_nao_volta();

notify pgrst, 'reload schema';
