-- manifest: **Functions both sides changed now carry both changes.** Deleting a contact asks who is calling (9792) and erases what points at the person (9815), and a colleague's personal contact cannot be deleted by naming it; the contact search, the conversation hand-over and the lock on new tables keep the origin's rule together with ours (9840, 9845, 9849). Whoever answers a conversation sees again the notice that its customer may have asked to stop receiving messages.
-- 9853 - one body for the functions both sides changed
--
-- Each side redefined these four with the timestamps interleaved, so in the chain the later one
-- dropped the earlier one's part. The baseline ends with these same bodies.

create or replace function public.fn_apagar_contato_com_historico(
  p_contact_id uuid,
  p_organization_id uuid
)
returns boolean
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_pessoa boolean := auth.uid() is not null;
begin
  if v_pessoa then
    -- The route's role, in the organization asked for, and support allowed to write.
    if not (public.fn_role_at_least(p_organization_id, 'agent')
            or public.fn_is_platform_admin_full())
       or not public.fn_support_write_allowed(p_organization_id) then
      return false;
    end if;
    if not public.fn_session_mfa_proven() then
      raise exception 'contact_delete_mfa_required' using errcode = '42501';
    end if;
    -- A record hidden from this seller, merged duplicates included, answers as if it were not there (9845).
    if p_contact_id in (select e from private.fn_contactos_escondidos() e) then
      return false;
    end if;
    -- The caller sees the record: `tenant_isolation_contacts_read`, and a personal contact is
    -- only for whoever marked it, or a manager once nobody owns it (9795). A definer function has to ask what RLS no longer does.
    if not exists (
      select 1 from public.contacts c
       where c.id = p_contact_id
         and c.organization_id = p_organization_id
         and (not c.is_personal
              or c.personal_owner_user_id = auth.uid()
              or (c.personal_owner_user_id is null
                  and public.fn_user_role_in_org(c.organization_id) in ('manager', 'admin')))
         and case
               when public.fn_is_platform_admin() then true
               when p_organization_id in (
                 select s.organization_id from public.fn_contact_scope() s where s.org_wide_read) then true
               when c.created_by_user_id = auth.uid() then true
               else public.fn_contact_visivel_por_dono(c.organization_id, c.id, c.created_by_user_id)
             end
    ) then
      return false;
    end if;
  end if;

  perform public.fn_lgpd_antes_de_apagar(p_contact_id, p_organization_id);

  -- For a person, only what they may change in the calendar (`calendar_appointments_write`).
  update public.calendar_appointments a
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
   where a.contact_id = p_contact_id
     and a.organization_id = p_organization_id
     and a.status = 'cancelled'
     and a.service_occurrence_id is null
     and (not v_pessoa
          or public.fn_is_platform_admin_full()
          or public.fn_role_at_least(a.organization_id, 'manager')
          or public.fn_can_view_appointment(a.organization_id, a.owner_user_id)
          or public.fn_colegas_podem_mexer_na_agenda(a.organization_id));

  -- RESTRICT (#752): history goes before the record, in the same transaction. For a person,
  -- only the conversations they see; if there is another, the foreign key refuses the
  -- record (23503) and nothing leaves.
  delete from public.messages m
   where m.contact_id = p_contact_id
     and m.organization_id = p_organization_id
     and (not v_pessoa or exists (
       select 1 from public.conversations c
        where c.id = m.conversation_id
          and c.organization_id = m.organization_id
          and public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id)));

  delete from public.conversations c
   where c.contact_id = p_contact_id
     and c.organization_id = p_organization_id
     and (not v_pessoa
          or public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id));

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

create or replace function public.fn_contatos_da_busca(
  p_org uuid,
  p_termo text default null,
  p_digitos text[] default null,
  p_limite integer default 120,
  -- #4434: pessoal não é achado FORA da aba dele, e DENTRO da aba o sinal
  -- inverte pelo MESMO booleano da lista. `p_dono` acompanha para o pessoal do
  -- colega não entrar — sem ele, `p_pessoal = true` abriria a ficha de todo
  -- mundo. Os dois ficam como PARÂMETRO, e não como constante: era o
  -- `.eq("is_personal", querPessoal)` + o filtro de dono que a consulta do
  -- PostgREST fazia antes desta fatia, e a regra não pode morar em dois lugares.
  p_pessoal boolean default false,
  p_dono uuid default null
) returns table (contact_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_digitos text[] := coalesce(p_digitos, '{}'::text[]);
  v_variante text;
  v_limite integer := greatest(1, least(coalesce(p_limite, 120), 500));
  v_achados uuid[] := '{}'::uuid[];
  v_ids uuid[];
  v_pessoal boolean := coalesce(p_pessoal, false);
begin
  if p_org is null then
    return;
  end if;
  -- Pertencer à organização é condição de ENTRADA, não filtro de saída: quem
  -- tem sessão e não é membro não recebe linha nenhuma (fail closed). A
  -- visibilidade fina (setor, responsável, plataforma) continua sendo a da
  -- política, na leitura final do handler. Sem `auth.uid()` a chamada vem do
  -- servidor (service role, worker, turno do agente), que já bypassa RLS em
  -- todo o schema — é a régua de `fn_conversation_assign`, e gatear aqui
  -- quebraria o MCP sem fechar nada que já não estivesse aberto.
  if auth.uid() is not null and p_org not in (select public.fn_user_org_ids()) then
    return;
  end if;
  if coalesce(p_termo, '') = '' and cardinality(v_digitos) = 0 then
    return;
  end if;
  -- Para uma pessoa, o dono do pessoal é sempre ela mesma, seja qual for o parâmetro.
  if v_pessoal and auth.uid() is not null then
    p_dono := auth.uid();
  end if;

  -- ─── 1. NOME E TELEFONE PRINCIPAL, NUM `or` SÓ ────────────────────────────
  --
  -- Os dois braços têm índice de trigrama (busca_sem_acento desde a 9098,
  -- phone_number nesta migration), e é isso que transforma o `or` num
  -- `BitmapOr`. Um braço sem índice derrubaria o plano inteiro de volta para a
  -- varredura da organização — foi o que aconteceu com a primeira versão desta
  -- função, que testava as variantes de telefone com `exists (select … unnest)`
  -- (medido: `Rows Removed by Filter: 40000` mesmo com os índices no lugar).
  -- Por isso cada variante de telefone virou um comando PRÓPRIO, abaixo.
  if coalesce(p_termo, '') <> '' then
    v_ids := array(
      select c.id
        from public.contacts c
       where c.organization_id = p_org
         and c.is_anonymized = false
         and c.is_personal = v_pessoal
         and (p_dono is null or c.personal_owner_user_id = p_dono)
         and (
           c.busca_sem_acento like '%' || p_termo || '%'
           or c.phone_number ilike '%' || p_termo || '%'
         )
       limit v_limite
    );
    v_achados := v_ids;
  end if;

  -- ─── 2. VARIANTES DE TELEFONE, UMA CONSULTA POR VARIANTE ──────────────────
  --
  -- O handler manda uma variante por vez (`p_digitos`), mas o formato admite
  -- mais de uma. Elas são alternativas na MESMA coluna, então viram comandos
  -- separados em vez de um `or` com um braço que o índice não alcança.
  for v_variante in select distinct x from unnest(v_digitos) as d(x) where x <> '' loop
    v_achados := v_achados || array(
      select c.id
        from public.contacts c
       where c.organization_id = p_org
         and c.is_anonymized = false
         and c.is_personal = v_pessoal
         and (p_dono is null or c.personal_owner_user_id = p_dono)
         and c.phone_number like '%' || v_variante || '%'
       limit v_limite
    );
    v_achados := v_achados || array(
      select c.id
        from public.contact_phones cp
        join public.contacts c on c.id = cp.contact_id
       where cp.organization_id = p_org
         and c.organization_id = p_org
         and c.is_anonymized = false
         and c.is_personal = v_pessoal
         and (p_dono is null or c.personal_owner_user_id = p_dono)
         and c.is_merged_into is null
         and cp.phone_number like '%' || v_variante || '%'
       limit v_limite
    );
  end loop;

  -- 9845: not even the id of a contact this session does not see. No session, nothing to hide.
  return query select distinct a.id from unnest(v_achados) as a(id)
   where a.id not in (select e from private.fn_contactos_escondidos() e) limit v_limite;
end;
$$;

create or replace function public.fn_conversation_assign(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_to_user_id uuid,
  p_reason text,
  p_expected_assignee uuid default null,
  p_enforce_expected boolean default false,
  p_source_job_id uuid default null,
  -- #4019: com `true`, o negócio aberto só ganha dono se estiver SEM dono,
  -- qualquer que seja o motivo. Fora de `'transfer'` essa já é a régua.
  p_negocio_so_sem_dono boolean default false
)
 RETURNS SETOF conversations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_from uuid;
  v_conv public.conversations%rowtype;
  v_numero uuid;
  v_trocou_de_numero boolean := false;
  v_continua uuid;
  -- #4019 — o negócio ABERTO do contato que acompanha o dono novo.
  v_negocios integer;
  v_negocio public.crm_leads%rowtype;
  -- Doc 178 (B) / doc 267 (A): só a transferência tira o negócio de alguém.
  v_so_sem_dono boolean := p_negocio_so_sem_dono or p_reason is distinct from 'transfer';
begin
  if not public.fn_support_write_allowed(p_organization_id) then raise exception 'support_readonly' using errcode='42501'; end if;
  -- #3926 — `p_source_job_id` é do RUNTIME (o turno que está executando),
  -- nunca de uma sessão de pessoa: recusar em vez de ignorar, porque ignorar
  -- em silêncio deixaria a atribuição de uma pessoa passando com o turno
  -- revogado sem ninguém saber por quê.
  if p_source_job_id is not null and auth.uid() is not null then
    raise exception 'source_job_requires_runtime_caller'
      using hint = 'p_source_job_id is set by the agent runtime, never by a user session';
  end if;
  if auth.uid() is not null
     and not public.fn_role_at_least(p_organization_id, 'agent') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'caller must be an active agent+ member of the organization';
  end if;

  if p_to_user_id is not null then
    if coalesce(public.fn_member_role_in_org(p_to_user_id, p_organization_id), 'none')
         not in ('agent','manager','admin') then
      raise exception 'assignee_not_eligible_member'
        using hint = 'target must be an active agent+ member of the organization';
    end if;
  end if;

  -- Conversa fora da visibilidade de quem chama responde como conversa
  -- inexistente (zero linhas). A regra fica no WHERE, com o dono da própria
  -- linha (reavaliado na versão nova se houver espera), nunca um valor do
  -- corpo. Service role (sem auth.uid) segue.
  --
  -- A EXCEÇÃO DA #3479: conversa SEM dono pode ser assumida por quem assume
  -- para si. Sem ela o modo "Só os seus" se morde: a conversa que nasceu do
  -- cadastro do contato tem dono nulo, o predicado do modo responde "não vejo"
  -- para dono nulo, e o claim — a operação que daria dono a ela — era recusado,
  -- com a tela dizendo "está com outro atendente" sobre uma conversa de
  -- ninguém. O termo se limita sozinho: exige dono nulo E dono novo =
  -- chamador, então conversa de colega (o caso que a 0685 protege), a
  -- transferência para terceiro e o release continuam respondendo zero linhas
  -- exatamente como antes.
  select * into v_conv
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
     and id not in (select e from private.fn_conversas_escondidas() e) -- 9849: not by naming a hidden one
     and (
       auth.uid() is null
       or public.fn_can_view_conversation(organization_id, assigned_to_user_id)
       or (assigned_to_user_id is null and p_to_user_id = auth.uid()
           and p_reason = 'claim' and p_enforce_expected
           -- A conversa NOVA, aberta pela equipe, ou a que quem chama enxerga
           -- pelo setor ou como participante — os dois termos de
           -- `conversations_select` que `fn_can_view_conversation` não conhece.
           -- A que já recebeu mensagem do cliente e está fora da vista de quem
           -- chama é da fila.
           and (
             not exists (
               select 1 from public.messages m
                where m.organization_id = conversations.organization_id
                  and m.conversation_id = conversations.id
                  and m.direction = 'inbound')
             or (organization_id, sector_id) in (
               select s.organization_id, s.sector_id
                 from public.fn_conversation_sector_scope() s)
             or exists (
               select 1 from public.conversation_participants cp
                where cp.organization_id = conversations.organization_id
                  and cp.conversation_id = conversations.id
                  and cp.user_id = auth.uid()
                  and cp.left_at is null)))
     )
     -- Contato pessoal: só quem o marcou mexe na conversa dele. Service role segue.
     and (
       auth.uid() is null
       or not exists (
         select 1 from public.contacts k
          where k.organization_id = conversations.organization_id
            and k.id = conversations.contact_id
            and k.is_personal
            and k.personal_owner_user_id is distinct from auth.uid())
     )
   for no key update;

  if not found then
    return;
  end if;

  v_from := v_conv.assigned_to_user_id;

  if p_enforce_expected and v_from is distinct from p_expected_assignee then
    return;
  end if;

  -- ─── #3642: o número segue o vendedor ──────────────────────────────────────
  -- Numa empresa com um número por vendedor (`channel_routing_policies` +
  -- `channel_routing_responsibles`), a troca de dono mudava só o dono: a
  -- conversa continuava no `channel_session_id` do vendedor ANTERIOR e o envio
  -- (que sai pela sessão da conversa) fazia o vendedor novo responder pelo
  -- WhatsApp do colega. Aqui a conversa passa para o número conectado do dono
  -- novo, na MESMA transação — e como esta é a porta única da atribuição, a
  -- regra vale para Transferir (um e em lote), Assumir, MCP, automação e a
  -- passagem de carteira sem nenhum deles precisar conhecê-la.
  --
  -- QUAL número é a `fn_numero_da_transferencia` — a mesma que o diálogo de
  -- Transferir consulta para avisar antes de confirmar, então o aviso e o efeito
  -- não divergem. Nulo = o número fica (número compartilhado, número sem dono,
  -- dono novo sem número conectado do mesmo canal, grupo, ou o contato já tem
  -- conversa no número novo). A transferência nunca falha por causa do número.
  v_numero := public.fn_numero_da_transferencia(p_organization_id, p_conversation_id, p_to_user_id);
  v_trocou_de_numero := v_numero is not null;

  -- ─── #3732: e quando o número NÃO pode seguir ──────────────────────────────
  -- O caso que a 9039 deixou em pé: o contato já tem conversa no número do dono
  -- novo, então o número fica, e a conversa ficava presa com o dono novo num
  -- número que não é dele (envio em 409, "transfira para você" — já feito).
  --
  -- A conversa que está NESSE número passa para o dono novo quando estava sem
  -- dono ou com o dono ANTERIOR: é a metade que faltava para ele ter onde
  -- responder. Conversa que já é de uma TERCEIRA pessoa não é tomada — quem a
  -- assumiu no meio continua com ela, e o aviso do envio diz o nome dele. A
  -- adoção passa por esta mesma função, então o evento da linha do tempo e o
  -- resto vão junto.
  if not v_trocou_de_numero and p_to_user_id is not null then
    select o.id into v_continua
      from public.conversations o
     where o.id = public.fn_conversa_que_continua(
             p_organization_id, p_conversation_id, p_to_user_id)
       and (o.assigned_to_user_id is null
            or o.assigned_to_user_id is not distinct from v_from)
       and o.assigned_to_user_id is distinct from p_to_user_id
       -- Doc 237, escolha 3-B: a conversa que a IA está atendendo fica com a
       -- IA. Sem esta condição, conversa sem dono e com a IA ativa era adotada
       -- e calada sem prazo (`bot_silenced_until = 'infinity'`), inclusive por
       -- tabela numa troca de carteira, que pula essa conversa de propósito.
       and public.comando_da_conversa(o) <> 'automatico';
  end if;

  update public.conversations
     set assigned_to_user_id = p_to_user_id,
         -- Desnormalizado JUNTO com o dono, na mesma transação: nunca existe
         -- uma janela em que id e nome discordam. NULL junto com o id quando
         -- a atribuição é removida (release) — nunca sobra um nome órfão de
         -- dono nenhum. Lido de auth.users porque quem chama esta função
         -- (RPC) não necessariamente tem acesso ao Admin API — a definer
         -- resolve por dentro.
         assigned_to_user_name = case
           when p_to_user_id is null then null
           else (select raw_user_meta_data ->> 'full_name' from auth.users where id = p_to_user_id)
         end,
         assigned_at = case when p_to_user_id is null then null else now() end,
         assignee_kind = case when p_to_user_id is null then null else 'user' end,
         status = case when p_to_user_id is null then 'open' else 'claimed' end,
         status_changed_at = now(),
         unread_count_for_assignee = 0,
         bot_silenced_until = case
           when p_reason = 'routing'  then bot_silenced_until
           when p_to_user_id is null  then (case when last_handoff_at is null
                                                 then null
                                                 else bot_silenced_until end)
           else 'infinity'::timestamptz
         end,
         -- #3642: o número acompanha o dono, e a thread do provider ANTERIOR não
         -- viaja — ela pertence ao número antigo.
         channel_session_id = case when v_trocou_de_numero then v_numero
                                   else channel_session_id end,
         provider_conversation_id = case when v_trocou_de_numero then null
                                         else provider_conversation_id end,
         updated_at = now()
   where id = p_conversation_id
   returning * into v_conv;

  insert into public.conversation_assignment_events
    (organization_id, conversation_id, from_user_id, to_user_id, changed_by, reason, source_job_id)
  values
    (p_organization_id, p_conversation_id, v_from, p_to_user_id, auth.uid(), p_reason, p_source_job_id);

  -- #3732: a conversa que continua no número do dono novo vai junto (depois do
  -- evento da conversa transferida, para a linha do tempo contar na ordem).
  if v_continua is not null then
    perform public.fn_conversation_assign(
      p_organization_id, v_continua, p_to_user_id, 'transfer', null, false, p_source_job_id,
      v_so_sem_dono);
  end if;

  -- ─── #4019: o NEGÓCIO ABERTO do contato acompanha o dono novo ──────────────
  --
  -- Porta única: Transferir (um e em lote), Assumir, MCP, automação, fila e
  -- carteira entram todos por aqui. A régua:
  --   · só status = 'open'; zero aberto = nada criado; mais de um = nada tocado
  --     (caminho 4 da issue, decisão de produto);
  --   · já é o dono novo: não escreve (o gatilho de crm_leads emite
  --     `lead.assigned` a cada UPDATE);
  --   · v_so_sem_dono (todo motivo que não é 'transfer'): só card SEM
  --     responsável — nunca tira o card de um colega;
  --   · com sessão, a escrita é a que a RLS de crm_leads_update já daria a quem
  --     clicou: enxergar o responsável atual E o novo (fn_can_view_lead) — mais
  --     a exceção do #4312, o dono do card entregando o próprio negócio.
  if p_to_user_id is not null then
    select count(*) into v_negocios
      from public.crm_leads l
     where l.organization_id = p_organization_id
       and l.contact_id = v_conv.contact_id
       and l.status = 'open';

    if v_negocios = 1 then
      -- Sem `for update`: o UPDATE abaixo repete `status = 'open'`, então uma
      -- corrida que feche o card entre a leitura e a escrita não é vencida por
      -- engano. Travar a linha aqui só acrescentaria, no caminho mais quente da
      -- atribuição, um lock de crm_leads DEPOIS do lock de conversations — a
      -- ordem inversa da automação que cria card e mexe na conversa.
      select * into v_negocio
        from public.crm_leads l
       where l.organization_id = p_organization_id
         and l.contact_id = v_conv.contact_id
         and l.status = 'open';

      if found
         and v_negocio.owner_user_id is distinct from p_to_user_id
         and (not v_so_sem_dono
              or (v_negocio.owner_user_id is null and v_negocio.owner_agent_id is null))
         -- A permissão é a de quem clicou: a mesma conta de crm_leads_update
         -- (USING sobre o responsável atual, WITH CHECK sobre o novo) — com a
         -- exceção do DONO do card, que entrega o que é dele (#4312).
         and (auth.uid() is null
              -- #4312: quando quem transfere é o DONO ATUAL do card, o destino
              -- não precisa ser visível a ele. Sem este termo, em `own`/
              -- `own_and_unassigned` o `fn_can_view_lead(A → B)` é falso, a
              -- escrita é pulada em SILÊNCIO e o negócio fica com quem saiu (o
              -- defeito da issue). Estreito de propósito: exige `'transfer'` —
              -- claim/routing/handoff entram com `v_so_sem_dono = true` e não
              -- passam por aqui — e exige que o card seja DELE.
              or (p_reason = 'transfer' and v_negocio.owner_user_id = auth.uid())
              or (public.fn_can_view_lead(p_organization_id, v_negocio.owner_user_id)
                  and public.fn_can_view_lead(p_organization_id, p_to_user_id)))
      then
        -- O trio dono/kind é o da migration 0070: owner_user_id sozinho produz
        -- card com dono e sem kind, que some do filtro e das métricas sem erro.
        update public.crm_leads
           set owner_user_id = p_to_user_id,
               owner_agent_id = null,
               owner_kind = 'user',
               assigned_at = now()
         where id = v_negocio.id
           and organization_id = p_organization_id
           and status = 'open'
           -- Sem lock na leitura: o responsável lido é a condição da escrita.
           -- Se alguém trocou o card no meio, a escrita não acontece.
           and owner_user_id is not distinct from v_negocio.owner_user_id
           and owner_agent_id is not distinct from v_negocio.owner_agent_id;
      end if;
    end if;
  end if;

  return next v_conv;
end;
$function$;

create or replace function public.fn_proteger_tabelas_de_organizacao()
returns void
language plpgsql
set search_path = public
as $f$
declare r record;
begin
 for r in
   select c.relname
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and not c.relrowsecurity
      and pg_has_role(c.relowner, 'usage')   -- a table of the operator's own role is not ours to change
      and exists (
        select 1 from pg_attribute a
         where a.attrelid = c.oid
           and a.attname = 'organization_id'
           and a.attnum > 0
           and not a.attisdropped)
    order by c.relname
 loop
   execute format('alter table public.%I enable row level security', r.relname);
   -- A sessão no máximo lê a própria organização; quem escreve é o servidor. A tabela que
   -- uma pessoa grava pela sessão liga a RLS e declara policy por comando com papel e o
   -- `grant` do tamanho do uso no mesmo bloco que a cria.
   execute format('revoke all on public.%I from anon', r.relname);
   execute format('revoke insert, update, delete, truncate, references, trigger on public.%I from authenticated', r.relname);
   execute format('drop policy if exists tenant_isolation_%s_all on public.%I', r.relname, r.relname);
   execute format(
     'create policy tenant_isolation_%s_all on public.%I for all
        using (organization_id in (select * from public.fn_user_org_ids()))
        with check (organization_id in (select * from public.fn_user_org_ids()))',
     r.relname, r.relname);
 end loop;
end $f$;

revoke execute on function public.fn_proteger_tabelas_de_organizacao() from public, anon, authenticated, service_role;

-- The notice of a possible opt-out points at a conversation, and whoever answers that conversation
-- settles it: the reading rule of 9793 did not know the kind and left it to managers.
create or replace function public.fn_aviso_aponta_para_algo_que_existe(
  p_org uuid,
  p_ref_kind text,
  p_ref_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_ref_kind in ('conversation', 'opt_out_review') and exists (
      select 1 from public.conversations c where c.id = p_ref_id and c.organization_id = p_org) then true
    when p_ref_kind = 'agent_case' and exists (
      select 1 from public.agent_cases k where k.id = p_ref_id and k.organization_id = p_org) then true
    when p_ref_kind = 'proposal' and exists (
      select 1 from public.crm_proposals p where p.id = p_ref_id and p.organization_id = p_org) then true
    when p_ref_kind = 'lead' and exists (
      select 1 from public.crm_leads l where l.id = p_ref_id and l.organization_id = p_org) then true
    when p_ref_kind in ('contact', 'jailbreak_escalation', 'lgpd_escalation') and exists (
      select 1 from public.contacts k where k.id = p_ref_id and k.organization_id = p_org) then true
    when p_ref_kind = 'followup_enrollment' and exists (
      select 1 from public.followup_enrollments e where e.id = p_ref_id and e.organization_id = p_org) then true
    when p_ref_kind = 'appointment' and exists (
      select 1 from public.calendar_appointments a where a.id = p_ref_id and a.organization_id = p_org) then true
    when p_ref_kind = 'task' and exists (
      select 1 from public.crm_tasks t where t.id = p_ref_id and t.organization_id = p_org) then true
    when p_ref_kind = 'ficha_do_contato' and (
      exists (select 1 from public.crm_leads l where l.contact_id = p_ref_id and l.organization_id = p_org)
      or exists (select 1 from public.conversations c where c.contact_id = p_ref_id and c.organization_id = p_org)) then true
    else p_org not in (select public.fn_user_org_ids())
  end
$$;

create or replace function public.fn_aviso_ao_alcance(
  p_org uuid,
  p_ref_kind text,
  p_ref_id uuid,
  p_para uuid
)
returns boolean
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_contato uuid;
begin
  if p_ref_kind is null or p_ref_kind in (
    'organization', 'plano', 'ai_budget', 'ai_agent', 'ai_provider_credential',
    'ai_knowledge_source', 'cache_hit_ratio', 'followup_flow', 'automation_rule_run',
    'job_queue', 'cron_jobs', 'channel_session', 'number_health', 'numero_mudo',
    'janela_de_envio_fechada', 'agenda_reminder_sender', 'catalog_feed_source',
    'hotelaria_propriedade') then
    return true;
  end if;
  if public.fn_aviso_de_contato_pessoal(p_org, p_ref_kind, p_ref_id) then
    return false;
  end if;
  if p_para = auth.uid() and p_ref_kind not in ('conversation', 'opt_out_review', 'agent_case', 'proposal') then
    return true;
  end if;

  -- `opt_out_review` guarda o id da CONVERSA: quem a atende resolve a dúvida de saída.
  if p_ref_kind in ('conversation', 'opt_out_review') then
    if exists (select 1 from public.conversations c where c.id = p_ref_id and c.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'agent_case' then
    if exists (select 1 from public.agent_cases k where k.id = p_ref_id and k.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'proposal' then
    if exists (select 1 from public.crm_proposals p where p.id = p_ref_id and p.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'lead' then
    if exists (select 1 from public.crm_leads l where l.id = p_ref_id and l.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'appointment' then
    if exists (select 1 from public.calendar_appointments a where a.id = p_ref_id and a.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind = 'task' then
    if exists (select 1 from public.crm_tasks t where t.id = p_ref_id and t.organization_id = p_org) then
      return true;
    end if;
  elsif p_ref_kind in ('contact', 'jailbreak_escalation', 'lgpd_escalation', 'followup_enrollment') then
    if p_ref_kind = 'followup_enrollment' then
      select e.contact_id into v_contato
        from public.followup_enrollments e where e.id = p_ref_id and e.organization_id = p_org;
    else
      select k.id into v_contato
        from public.contacts k where k.id = p_ref_id and k.organization_id = p_org;
    end if;
    if v_contato is not null then
      if exists (select 1 from public.crm_leads l where l.contact_id = v_contato and l.organization_id = p_org) then
        return true;
      end if;
      if exists (select 1 from public.conversations c where c.contact_id = v_contato and c.organization_id = p_org) then
        return true;
      end if;
      return not public.fn_aviso_aponta_para_algo_que_existe(p_org, 'ficha_do_contato', v_contato);
    end if;
  else
    -- `hotelaria_reserva` (o texto leva o nome do hóspede) e tipo ainda não classificado.
    return public.fn_is_platform_admin() or public.fn_role_at_least(p_org, 'manager');
  end if;

  return not public.fn_aviso_aponta_para_algo_que_existe(p_org, p_ref_kind, p_ref_id);
end
$$;

-- Two kinds that arrived with 9793 and the agent's notes.
create or replace function private.fn_tipos_de_referencia()
returns table (tipo text, alvo text) language sql immutable set search_path = '' as $$
  values
    ('contact', 'contacts'), ('lead', 'crm_leads'), ('crm_lead', 'crm_leads'),
    ('conversation', 'conversations'), ('conversation_note', '*'), ('org_memory_entry', '*'), ('ficha_do_contato', 'contacts'), ('opt_out_review', 'conversations'),
    ('appointment', 'calendar_appointments'), ('calendar_appointment', 'calendar_appointments'),
    ('agenda_reminder_sender', 'calendar_appointments'),
    ('proposal', 'crm_proposals'), ('agent_case', 'agent_cases'), ('task', 'crm_tasks'), ('crm_task', 'crm_tasks'),
    ('followup_enrollment', 'followup_enrollments'), ('demanda', 'demandas'), ('voice_call', 'voice_calls'),
    ('message', 'messages'), ('order', 'orders'), ('lgpd_request', 'lgpd_requests'),
    ('automation_rule_run', 'automation_rule_runs'), ('ai_agent_run', 'ai_agent_runs'), ('job_queue', 'job_queue'), ('job', 'job_queue'), ('meta_ctwa_click', 'meta_ctwa_click_dispatches'),
    ('hotelaria_reserva', 'hotelaria_reservas'), ('agent_inbox_item', '*'),
    ('jailbreak_escalation', '*'), ('lgpd_escalation', '*'), ('money_repair', '*'),
    ('organization', null), ('user', null), ('channel_session', null), ('number_health', null), ('numero_mudo', null),
    ('janela_de_envio_fechada', null), ('ai_agent', null), ('ai_budget', null), ('ai_provider_credential', null),
    ('ai_knowledge_source', null), ('cache_hit_ratio', null), ('plano', null), ('followup_flow', null),
    ('catalog_feed_source', null), ('catalog_feed_price', null), ('hotelaria_propriedade', null), ('incident', null),
    ('nuvemshop_integration', null), ('nuvemshop_webhook', null), ('yampi_webhook', null),
    ('loja_integrada_webhook', null), ('external', null)
$$;

-- An install that applies files one by one runs 9790 after 9850, which gave the session back the reading of these.
revoke all on public.idempotency_keys, public.outbound_copies from public, anon, authenticated;

-- 9796 runs after the rewrite that asks for the role once per statement and wrote this policy the old way.
drop policy if exists papel_minimo_insert on public.messages;
create policy papel_minimo_insert on public.messages
  as restrictive for insert to authenticated
  with check (
    (organization_id in (select public.fn_orgs_com_papel('agent'))
      or (select public.fn_is_platform_admin_full()))
    and direction = 'outbound'
    and sent_via in ('user', 'crm')
    and sent_by_user_id = (select auth.uid())
    and sent_on_behalf_of_user_id is null
    and media_url is null
    and media_storage_path is null
    and exists (
      select 1 from public.conversations c
       where c.id = messages.conversation_id
         and c.organization_id = messages.organization_id
         and c.contact_id = messages.contact_id
         and c.channel_session_id = messages.channel_session_id
    )
  );

-- The rule of the hidden contact is written out per table: the two new kinds only count once it is applied again.
select public.fn_aplicar_contacto_escondido();

notify pgrst, 'reload schema';
