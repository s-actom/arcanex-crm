-- manifest: The published version of an agent is a version of the same organization, by a composite key that clears only the version when it is deleted.
-- ---- the automatic reply reads a version of the same organization (migration 9864) ----
create or replace function public.fn_automatico_da_conversa(
  p_organization_id    uuid,
  p_channel_session_id uuid,
  p_contato_id         uuid
) returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $automatico$
declare
  v_quem        boolean;
  v_metadata    jsonb;
  v_numeros     jsonb;
  v_variantes   text[];
  v_numero      text;
  v_telefone    text;
  v_identidades jsonb;
  v_identidade  text;
begin
  -- (a) HÁ QUEM ATENDA ESTE NÚMERO? Espelho de `haQuemAtendaASessao`
  -- (lib/ai/agents/quem-atende-a-sessao.ts): agente publicado na sessão, ou
  -- roteador ativo nela cujo fallback/membro pode EXECUTAR (versão publicada,
  -- não arquivado, não pausado). Medir a existência da linha em
  -- `ai_router_members` deixaria o portão aberto para roteador de membros todos
  -- pausados — a mesma correção que o SQL do worker já carrega.
  select
    exists (
      select 1
        from public.ai_agents a
        join public.ai_agent_versions v on v.id = a.published_version_id and v.organization_id = a.organization_id
       where a.organization_id = p_organization_id
         and a.archived_at is null
         and a.paused_at is null
         and v.status = 'published'
         and v.channel_session_id = p_channel_session_id
    )
    or exists (
      select 1
        from public.ai_routers r
       where r.organization_id = p_organization_id
         and r.is_active
         and r.channel_session_id = p_channel_session_id
         and (
           exists (
             select 1
               from public.ai_agents fa
               join public.ai_agent_versions fv on fv.id = fa.published_version_id and fv.organization_id = fa.organization_id
              where fa.id = r.fallback_agent_id
                and fa.organization_id = p_organization_id
                and fa.archived_at is null
                and fa.paused_at is null
                and fv.status = 'published'
           )
           or exists (
             select 1
               from public.ai_router_members m
               join public.ai_agents ma on ma.id = m.agent_id
               join public.ai_agent_versions mv on mv.id = ma.published_version_id and mv.organization_id = ma.organization_id
              where m.router_id = r.id and m.organization_id = r.organization_id
                and ma.organization_id = p_organization_id
                and ma.archived_at is null
                and ma.paused_at is null
                and mv.status = 'published'
           )
         )
    )
  into v_quem;

  if v_quem is not true then
    return false;
  end if;

  -- (b) O CANAL ESTÁ EM PRÉ-GO-LIVE? Espelho de `contatoPodeTestar`
  -- (lib/ai/elegibilidade/pre-go-live.ts): as DUAS listas do canal — telefones
  -- e identidades sociais — são a ÚNICA autorização positiva. O nono dígito é
  -- comparado nas duas direções por `fn_telefone_variantes`; a identidade
  -- social, por igualdade exata (a conta conectada faz parte dela).
  select s.metadata
    into v_metadata
    from public.channel_sessions s
   where s.id = p_channel_session_id
     and s.organization_id = p_organization_id;

  -- Canal sem metadata (o legado) não tem gate: nada a perguntar.
  if v_metadata is null then
    return true;
  end if;
  if coalesce(v_metadata ->> 'ai_gate', '') <> 'allowlist' then
    return true;
  end if;
  if coalesce(v_metadata ->> 'ai_gate_mode', '') <> 'pre_go_live' then
    return true;
  end if;

  v_numeros := v_metadata -> 'ai_test_phone_numbers';
  if v_numeros is null or jsonb_typeof(v_numeros) <> 'array' or jsonb_array_length(v_numeros) = 0 then
    v_numeros := null;
  end if;
  v_identidades := v_metadata -> 'ai_test_social_identities';
  if v_identidades is null or jsonb_typeof(v_identidades) <> 'array' or jsonb_array_length(v_identidades) = 0 then
    v_identidades := null;
  end if;
  if v_numeros is null and v_identidades is null then
    return false;
  end if;
  -- O contato é resolvido AQUI DENTRO, e não no wrapper: `comando_da_conversa`
  -- é campo calculado de conversa e a issue #2739 proíbe subconsulta a
  -- `contacts` por linha (o invariante `o-comando-da-conversa-le-o-bit-do-contato`
  -- mede). E só NESTE ponto: quem chega aqui é a conversa de um canal em
  -- pré-go-live com alguma lista de teste preenchida.
  select ct.phone_number, ct.social_identity
    into v_telefone, v_identidade
    from public.contacts ct
   where ct.id = p_contato_id
     and ct.organization_id = p_organization_id;

  -- Identidade social: igualdade exata, item fora da forma IGNORADO — a mesma
  -- regra de `lerIdentidadesSociaisDeTeste` (zod).
  if v_identidades is not null and v_identidade is not null and btrim(v_identidade) <> '' then
    if exists (
      select 1
        from jsonb_array_elements(v_identidades) as e(item)
       where jsonb_typeof(e.item) = 'string'
         and (e.item #>> '{}') ~ '^(instagram|facebook):[0-9a-fA-F]{24}:[A-Za-z0-9_.-]{1,128}$'
         and (e.item #>> '{}') = btrim(v_identidade)
    ) then
      return true;
    end if;
  end if;

  if v_numeros is null or v_telefone is null or btrim(v_telefone) = '' then
    return false;
  end if;

  v_variantes := public.fn_telefone_variantes(v_telefone);
  if coalesce(array_length(v_variantes, 1), 0) = 0 then
    return false;
  end if;

  for v_numero in select jsonb_array_elements_text(v_numeros) loop
    -- Item inválido é IGNORADO, nunca vira match permissivo — a mesma regra de
    -- `lerNumerosDeTeste` (zod): só telefone com DDI e ao menos 8 dígitos.
    if v_numero ~ '^\+[1-9][0-9 ()-]*$'
       and length(regexp_replace(v_numero, '\D', '', 'g')) >= 8
       and public.fn_telefone_variantes(v_numero) && v_variantes
    then
      return true;
    end if;
  end loop;

  return false;
end;
$automatico$;

comment on function public.fn_automatico_da_conversa(uuid, uuid, uuid)
  is 'Há agente que vai responder ESTA conversa? Espelho SQL do portão do dreno (haQuemAtendaASessao) + pré-go-live (contatoPodeTestar: telefone OU identidade social). Recebe o CONTATO (não o telefone) e resolve o número e a identidade por dentro, com a empresa: o wrapper comando_da_conversa não pode voltar a consultar contacts por linha (issue #2739). false = sem agente publicado no número, ou contato fora das listas de teste do canal. Issues #4012 e testadores sociais.';

revoke execute on function public.fn_automatico_da_conversa(uuid, uuid, uuid) from public, anon, authenticated;
grant  execute on function public.fn_automatico_da_conversa(uuid, uuid, uuid) to service_role;

-- ---- the published version of an agent is of its organization: rules and data (migration 9864) ----
-- ---- the published version of an agent is of its organization (migration 9864) ----
-- The foreign key keeps its name, which the API uses in embeds. Deleting the version clears only the pointer.
-- An agent pointing outside its organization loses the pointer: a notice and an audit row say so.
create unique index if not exists uq_ai_agent_versions_org_id
  on public.ai_agent_versions (organization_id, id);

do $agent$
begin
  if exists (select 1 from pg_catalog.pg_constraint
              where conname = 'ai_agents_published_version_id_fkey'
                and conrelid = 'public.ai_agents'::regclass and cardinality(conkey) = 2) then
    return;
  end if;
  lock table public.ai_agents, public.ai_agent_versions in share row exclusive mode;

  with crossed as (
    select a.id
      from public.ai_agents a
      join public.ai_agent_versions v on v.id = a.published_version_id
     where v.organization_id <> a.organization_id
  ), cleared as (
    update public.ai_agents a
       set published_version_id = null
      from crossed c
     where a.id = c.id
    returning a.id, a.organization_id
  ), noticed as (
    insert into public.agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
    select x.organization_id, 'other', 'warn', w.title, w.body, 'ai_agent', x.id
      from cleared x
      join public.organizations o on o.id = x.organization_id
      join (values
      ('en', 'AI agent is not replying',
       'The published version of this agent was removed for safety. It will not reply until it is published again.'),
      ('pt', 'Agente de IA sem responder',
       'A versão publicada deste agente foi retirada por segurança. Ele fica sem responder até ser publicado novamente.'),
      ('es', 'El agente de IA no está respondiendo',
       'La versión publicada de este agente se retiró por seguridad. No responderá hasta que se publique de nuevo.'),
      ('pt-PT', 'Agente de IA sem responder',
       'A versão publicada deste agente foi retirada por segurança. O agente não responde até voltar a ser publicado.'),
      ('fr', 'L''agent IA ne répond pas',
       'La version publiée de cet agent a été retirée par sécurité. Il ne répondra pas tant qu''il n''aura pas été publié de nouveau.'),
      ('uk', 'ШІ-агент не відповідає',
       'З міркувань безпеки опубліковану версію цього агента вилучено. Він не відповідатиме, доки його не опублікують знову.'),
      ('tr', 'Yapay zekâ temsilcisi yanıt vermiyor',
       'Bu temsilcinin yayımlanmış sürümü güvenlik nedeniyle kaldırıldı. Yeniden yayımlanana kadar yanıt vermeyecek.'),
      ('zh', 'AI 智能体已停止回复',
       '出于安全原因，该智能体的已发布版本已被移除。在重新发布之前，它不会回复。'),
      ('nl', 'AI-agent antwoordt niet',
       'De gepubliceerde versie van deze agent is om veiligheidsredenen ingetrokken. De agent antwoordt niet totdat hij opnieuw is gepubliceerd.')) as w(lang, title, body)
        on w.lang = case when o.locale = 'pt-PT' then o.locale
                   when split_part(o.locale, '-', 1) in ('pt', 'es', 'fr', 'tr', 'uk', 'zh', 'nl')
                        then split_part(o.locale, '-', 1) else 'en' end
    on conflict do nothing
  )
  insert into public.api_audit_log (organization_id, action, resource_type, resource_id, bypassed_rls, metadata)
  select organization_id, 'ai_agent.published_version_cleared', 'ai_agent', id, true, '{"migration": "9864"}'::jsonb
    from cleared;

  alter table public.ai_agents drop constraint if exists ai_agents_published_version_id_fkey;
  alter table public.ai_agents add constraint ai_agents_published_version_id_fkey
    foreign key (organization_id, published_version_id)
    references public.ai_agent_versions (organization_id, id)
    on delete set null (published_version_id);
end
$agent$;
