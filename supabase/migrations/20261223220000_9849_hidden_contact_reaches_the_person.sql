-- 9849 - "Hide other sellers' contacts" reaches the person record
-- manifest: **"Hide other sellers' contacts" now also hides the person record of a hidden contact.** A restricted seller no longer reads, changes or links the person (name, e-mail, job title) behind a contact they cannot see, cannot take over its unassigned conversation by identifier, and no longer resolves its handoff notice. They read only the imports they ran, and a merged duplicate stays as hidden as the record it was merged into. With the option off, and for managers, owners and the server, nothing changes.

create or replace function private.fn_contactos_escondidos()
returns setof uuid language sql stable security definer set search_path = '' as $$
  with recursive ambito as materialized (
    select s.organization_id from public.fn_contact_scope() s
     where not s.org_wide_read and not (select public.fn_is_platform_admin())
  ), com_algum_dono as materialized (
    select d.organization_id, d.contact_id from private.fn_contactos_com_dono(false) d
  ), diretos as materialized (
    select k.id from public.contacts k
     where k.organization_id in (select a.organization_id from ambito a)
       and k.created_by_user_id is distinct from (select auth.uid())
       and (k.organization_id, k.id) not in (select d.organization_id, d.contact_id from private.fn_contactos_com_dono(true) d)
       and (k.created_by_user_id is not null
            or (k.organization_id, k.id) in (select d.organization_id, d.contact_id from com_algum_dono d))
  ), acima (id, principal) as (
    -- A merged record left without creator and without owner follows the one it was merged into, up the chain.
    select k.id, k.is_merged_into from public.contacts k
     where k.organization_id in (select a.organization_id from ambito a)
       and k.is_merged_into is not null and k.created_by_user_id is null
       and (k.organization_id, k.id) not in (select d.organization_id, d.contact_id from com_algum_dono d)
    union
    select a.id, k.is_merged_into from acima a join public.contacts k on k.id = a.principal where k.is_merged_into is not null
  )
  select id from diretos
  union
  select a.id from acima a where a.principal in (select d.id from diretos d)
$$;

-- Writes a restrictive policy only when the one in place is not the wanted one: each policy dropped or created holds
-- entries of the lock table until commit, and the update is one transaction. The comment keeps a hash of the wanted
-- text together with what the database stored for it, so an older version and a hand edit both get rewritten. Both
-- expressions null: the table must not have this policy.
create or replace function private.fn_repor_politica(p_tabela text, p_nome text, p_verbo text, p_using text, p_check text)
returns void language plpgsql set search_path = '' as $$
declare v_rel oid := pg_catalog.to_regclass(pg_catalog.format('public.%I', p_tabela)); v_antiga oid; v_marca text;
  -- What is wanted and what is stored, in one hash. The deparsed text depends on search_path, fixed above.
  v_hash constant text := $q$
    select pg_catalog.md5(pg_catalog.concat_ws('|', $2, coalesce($3, '-'), coalesce($4, '-'), k.polpermissive, k.polcmd,
             k.polroles::pg_catalog.regrole[], coalesce(pg_catalog.pg_get_expr(k.polqual, k.polrelid), '-'),
             coalesce(pg_catalog.pg_get_expr(k.polwithcheck, k.polrelid), '-')))
      from pg_catalog.pg_policy k where k.oid = $1$q$;
begin
  select k.oid, pg_catalog.obj_description(k.oid, 'pg_policy') into v_antiga, v_marca
    from pg_catalog.pg_policy k where k.polrelid = v_rel and k.polname = p_nome;
  if v_antiga is not null then
    if p_using is not null or p_check is not null then
      declare v_atual text;
      begin
        execute v_hash into v_atual using v_antiga, p_verbo, p_using, p_check;
        if v_atual = v_marca then return; end if;
      end;
    end if;
    execute pg_catalog.format('drop policy %I on public.%I', p_nome, p_tabela);
  end if;
  if p_using is null and p_check is null then return; end if;
  execute pg_catalog.format('create policy %I on public.%I as restrictive for %s to authenticated', p_nome, p_tabela, p_verbo)
    || coalesce(' using (' || p_using || ')', '') || coalesce(' with check (' || p_check || ')', '');
  select k.oid into v_antiga from pg_catalog.pg_policy k where k.polrelid = v_rel and k.polname = p_nome;
  execute v_hash into v_marca using v_antiga, p_verbo, p_using, p_check;
  execute pg_catalog.format('comment on policy %I on public.%I is %L', p_nome, p_tabela, v_marca);
end $$;
revoke all on function private.fn_repor_politica(text, text, text, text, text) from public, anon, authenticated, service_role;

-- Read always; change, delete and create only where a session has a permissive policy to do so (a table only the
-- server writes keeps having no write policy at all). Creating is checked on the four records that would give the
-- caller a view of the contact or a hold on it. Runs again after a module creates a table or a key.
create or replace function public.fn_aplicar_contacto_escondido() returns void
language plpgsql set search_path = public as $$
declare t record; v_cmd text; v_regra text;
begin
  if current_setting('arcanex.adiar_regra_do_contacto', true) = 'on' then return; end if;
  for t in
    select d.tabela
      from (select distinct p.tabela from private.fn_pendentes_do_contacto() p) d
      join pg_class c on c.relname = d.tabela and c.relnamespace = 'public'::regnamespace and c.relrowsecurity
     where has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'insert')
        or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete')
  loop
    foreach v_cmd in array array['select', 'insert', 'update', 'delete'] loop
      v_regra := null;
      if (v_cmd = 'select' or exists (
            select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.tabela and p.permissive = 'PERMISSIVE'
               and p.cmd in (upper(v_cmd), 'ALL') and p.roles && array['public', 'authenticated']::name[]))
         and (v_cmd <> 'insert' or t.tabela in ('crm_leads', 'conversations', 'crm_tasks', 'calendar_appointments')) then
        v_regra := case v_cmd when 'insert' then private.fn_ligacoes_do_contacto(t.tabela)
                              else private.fn_regra_do_contacto(t.tabela) end;
        -- A wanted rule that comes out empty would drop the policy without a word.
        if v_regra is null then raise exception 'contacto_escondido: empty rule for % (%)', t.tabela, v_cmd; end if;
      end if;
      perform private.fn_repor_politica(t.tabela, 'contacto_escondido_' || v_cmd, v_cmd,
        case when v_cmd <> 'insert' then v_regra end, case when v_cmd = 'insert' then v_regra end);
    end loop;
  end loop;
end $$;

-- An import carries the client's data in its rows (the refused ones have no contact to hide them by) and in its file
-- name: a restricted seller reads only the batches they created.
select private.fn_repor_politica('import_batches', 'lote_alheio_select', 'select',
  'organization_id not in (select o from private.fn_orgs_restritas() o) or created_by = (select auth.uid())', null);
select private.fn_repor_politica('import_rows', 'lote_alheio_select', 'select',
  'organization_id not in (select o from private.fn_orgs_restritas() o)
     or batch_id in (select b.id from public.import_batches b where b.created_by = (select auth.uid()))', null);

-- 9849 — a person record copies the name and e-mail of a contact, and it is `contacts.person_id` that points at it, so
-- the derived rule does not reach it. Hidden: linked to a hidden contact and to no contact the caller sees.
create or replace function private.fn_pessoas_escondidas()
returns setof uuid language sql stable security definer set search_path = '' as $$
  with escondidos as materialized (select e as id from private.fn_contactos_escondidos() e)
  select k.person_id
    from public.contacts k
    left join escondidos h on h.id = k.id
   where k.person_id is not null and k.organization_id in (select o from private.fn_orgs_restritas() o)
   group by k.person_id
  -- A merged duplicate left without an owner must not reopen the person.
  having bool_or(h.id is not null) and not bool_or(h.id is null and k.is_merged_into is null)
$$;
revoke all on function private.fn_pessoas_escondidas() from public, anon;
grant execute on function private.fn_pessoas_escondidas() to authenticated, service_role;

-- Restrictive, so they only narrow. Writing a link is checked too: a foreign key does not apply row security, and a
-- link to a contact of the caller's own would open a hidden person.
do $$
declare t record; v_regra text;
begin
  for t in
    select * from (values
      ('people', 'select', 'id'), ('people', 'update', 'id'), ('people', 'delete', 'id'),
      ('company_people', 'select', 'person_id'), ('company_people', 'insert', 'person_id'),
      ('company_people', 'update', 'person_id'), ('company_people', 'delete', 'person_id'),
      ('contacts', 'insert', 'person_id'), ('contacts', 'update', 'person_id'),
      ('import_rows', 'select', 'person_id'), ('import_rows', 'delete', 'person_id')
    ) v(tabela, verbo, coluna)
  loop
    v_regra := format('(select not exists (select 1 from private.fn_orgs_restritas())) or %I is null or %I not in (select e from private.fn_pessoas_escondidas() e)',
                      t.coluna, t.coluna);
    perform private.fn_repor_politica(t.tabela, 'pessoa_escondida_' || t.verbo, t.verbo,
      case when t.verbo = 'insert' then null when t.verbo = 'update' and t.tabela = 'contacts' then 'true' else v_regra end,
      case when t.verbo = 'insert' or (t.verbo = 'update' and t.tabela = 'contacts') then v_regra end);
  end loop;
end $$;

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
           and p_reason = 'claim' and p_enforce_expected)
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
revoke all     on function public.fn_conversation_assign(uuid, uuid, uuid, text, uuid, boolean, uuid, boolean) from public;
revoke execute on function public.fn_conversation_assign(uuid, uuid, uuid, text, uuid, boolean, uuid, boolean) from anon;
grant  execute on function public.fn_conversation_assign(uuid, uuid, uuid, text, uuid, boolean, uuid, boolean)
  to authenticated, service_role;

create or replace function public.fn_passagem_devolvida(
  p_organization_id uuid,
  p_conversation_id uuid
) returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_fechadas integer;
begin
  -- Mesmo padrão de `fn_conversation_assign`: quando há sessão, ela precisa ser
  -- de um membro `agent`+ da organização. Sem sessão (worker com service key) a
  -- checagem não se aplica — quem tem a chave já tem tudo.
  if auth.uid() is not null
     and not public.fn_role_at_least(p_organization_id, 'agent') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'caller must be an active agent+ member of the organization';
  end if;

  update public.passagens_de_atendimento
     set reconhecido_em = now()
   where organization_id = p_organization_id
     and conversation_id = p_conversation_id
     and conversation_id not in (select e from private.fn_conversas_escondidas() e) -- 9847: not a hidden contact's
     and reconhecido_em is null;
  get diagnostics v_fechadas = row_count;

  update public.agent_inbox_items
     set status = 'resolved',
         resolved_at = now()
   where organization_id = p_organization_id
     and kind = 'handoff'
     and ref_kind = 'conversation'
     and ref_id = p_conversation_id
     and ref_id not in (select e from private.fn_conversas_escondidas() e) -- 9849: not a hidden contact's
     and status = 'open';

  return v_fechadas;
end;
$$;

revoke all     on function public.fn_passagem_devolvida(uuid, uuid) from public, anon;
grant  execute on function public.fn_passagem_devolvida(uuid, uuid) to authenticated, service_role;

select public.fn_aplicar_contacto_escondido();

notify pgrst, 'reload schema';
