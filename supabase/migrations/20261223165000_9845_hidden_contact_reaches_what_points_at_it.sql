-- 9845 - a hidden contact hides what points at it
-- manifest: **"Hide other sellers' contacts" now reaches what points at the contact.** Phones, identities, notes, calls, proposals (and their PDF), tasks, appointments and every other record linked to a hidden contact, deal or conversation can no longer be read, changed or deleted by that seller. A task or appointment the seller is responsible for stays visible. With the option off, nothing changes.
--
-- One rule, shared by the contact and by what points at it. Sets are worked out once per statement.

create or replace function private.fn_contactos_escondidos()
returns setof uuid language sql stable security definer set search_path = '' as $$
  with ambito as materialized (
    select s.organization_id from public.fn_contact_scope() s
     where not s.org_wide_read and not (select public.fn_is_platform_admin())
  )
  select k.id from public.contacts k
   where k.organization_id in (select a.organization_id from ambito a)
     and k.created_by_user_id is distinct from (select auth.uid())
     and (k.organization_id, k.id) not in (select d.organization_id, d.contact_id from private.fn_contactos_com_dono(true) d)
     and (k.created_by_user_id is not null
          or (k.organization_id, k.id) in (select d.organization_id, d.contact_id from private.fn_contactos_com_dono(false) d))
$$;

create or replace function private.fn_negocios_escondidos()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select l.id from public.crm_leads l
   where l.organization_id in (select s.organization_id from public.fn_contact_scope() s where not s.org_wide_read)
     and l.contact_id in (select e from private.fn_contactos_escondidos() e)
$$;

create or replace function private.fn_conversas_escondidas()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select c.id from public.conversations c
   where c.organization_id in (select s.organization_id from public.fn_contact_scope() s where not s.org_wide_read)
     and c.contact_id in (select e from private.fn_contactos_escondidos() e)
$$;

-- The caller's own appointments, as owner or additional responsible.
create or replace function private.fn_compromissos_meus()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select r.appointment_id from public.calendar_appointment_responsibles r where r.user_id = (select auth.uid())
$$;

-- The PDF of a proposal is `<organization>/<proposal>.pdf`.
create or replace function private.fn_pdfs_escondidos()
returns setof text language sql stable security definer set search_path = '' as $$
  select p.organization_id::text || '/' || p.id::text || '.pdf' from public.crm_proposals p
   where p.contact_id in (select e from private.fn_contactos_escondidos() e)
      or p.lead_id in (select n from private.fn_negocios_escondidos() n)
      or p.conversation_id in (select c from private.fn_conversas_escondidas() c)
$$;

revoke all on function private.fn_contactos_escondidos(), private.fn_negocios_escondidos(), private.fn_conversas_escondidas(),
  private.fn_compromissos_meus(), private.fn_pdfs_escondidos() from public, anon;
grant execute on function private.fn_contactos_escondidos(), private.fn_negocios_escondidos(), private.fn_conversas_escondidas(),
  private.fn_compromissos_meus(), private.fn_pdfs_escondidos() to authenticated, service_role;

-- Restrictive policies on every table a session can reach that hangs from a contact. The list comes from the schema.
-- Hanging: a column that names a contact, deal, conversation or polymorphic record, a foreign key to one of those
-- three, or a foreign key to a table that hangs (at any depth).
create or replace function private.fn_pendentes_do_contacto()
returns table (tabela text, coluna text, alvo text) language sql stable set search_path = '' as $$
  with recursive fk as materialized (
    select k.conrelid as filho, a.attname::text as coluna, k.confrelid as pai
      from pg_catalog.pg_constraint k
      cross join lateral unnest(k.conkey, k.confkey) as par(no_filho, no_pai)
      join pg_catalog.pg_attribute a on a.attrelid = k.conrelid and a.attnum = par.no_filho and a.atttypid = 'uuid'::regtype
      join pg_catalog.pg_attribute r on r.attrelid = k.confrelid and r.attnum = par.no_pai and r.attname = 'id'
     where k.contype = 'f' and k.conrelid <> k.confrelid and k.conrelid <> 'public.contacts'::regclass
  ), direta as materialized (
    select c.oid as filho, a.attname::text as coluna,
           case a.attname when 'contact_id' then 'contacts' when 'conversation_id' then 'conversations'
                          when 'lead_id' then 'crm_leads' when 'crm_lead_id' then 'crm_leads' else '*' end as alvo
      from pg_catalog.pg_class c
      join pg_catalog.pg_attribute a on a.attrelid = c.oid and not a.attisdropped and a.atttypid = 'uuid'::regtype
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relname <> 'contacts'
       and a.attname in ('contact_id', 'lead_id', 'crm_lead_id', 'conversation_id', 'ref_id', 'target_id', 'entity_id')
    union
    select f.filho, f.coluna, p.relname::text from fk f join pg_catalog.pg_class p on p.oid = f.pai
     where f.pai in ('public.contacts'::regclass, 'public.crm_leads'::regclass, 'public.conversations'::regclass)
  ), pendem(oid) as (
    select d.filho from direta d
    union
    select f.filho from fk f join pendem p on p.oid = f.pai
  ), todas as (
    select filho, coluna, alvo from direta
    union
    -- Only for a table with no column of its own: its rows follow the parent's.
    select f.filho, f.coluna, p.relname::text
      from fk f join pendem q on q.oid = f.pai join pg_catalog.pg_class p on p.oid = f.pai
     where f.filho not in (select d.filho from direta d)
  )
  select c.relname::text, t.coluna, t.alvo from todas t
    join pg_catalog.pg_class c on c.oid = t.filho and c.relnamespace = 'public'::regnamespace
$$;

-- The condition a row of this table has to meet to be read, changed or deleted. Null: the table does not hang.
create or replace function private.fn_regra_do_contacto(p_tabela text)
returns text language sql stable set search_path = '' as $$
  select case p_tabela
           -- What is the caller's own stays.
           when 'crm_tasks' then 'assigned_to = (select auth.uid()) or (' || g.regra || ')'
           when 'calendar_appointments' then
             'owner_user_id = (select auth.uid()) or id in (select m from private.fn_compromissos_meus() m) or (' || g.regra || ')'
           else g.regra end
    from (
      select string_agg(format('(%1$I is null or %2$s)', d.coluna,
               (select string_agg(format('%I not in (select e from %s e)', d.coluna, s.fonte), ' and ')
                  from unnest(case d.alvo
                    when 'contacts' then array['private.fn_contactos_escondidos()']
                    when 'crm_leads' then array['private.fn_negocios_escondidos()']
                    when 'conversations' then array['private.fn_conversas_escondidas()']
                    when '*' then array['private.fn_contactos_escondidos()', 'private.fn_negocios_escondidos()',
                                        'private.fn_conversas_escondidas()', 'private.fn_ids_escondidos(''calendar_appointments'')']
                    else array[format('private.fn_ids_escondidos(%L)', d.alvo)] end) as s(fonte))),
             ' and ' order by d.coluna, d.alvo) as regra
        from private.fn_pendentes_do_contacto() d where d.tabela = p_tabela
    ) g where g.regra is not null
$$;
revoke all on function private.fn_pendentes_do_contacto(), private.fn_regra_do_contacto(text) from public, anon, authenticated;

-- The rows of a parent the caller may not see, whatever the parent's own policies hide besides.
create or replace function private.fn_ids_escondidos(p_tabela text)
returns setof uuid language plpgsql stable security definer set search_path = '' as $$
declare v_regra text;
begin
  -- Nobody restricted (option off, manager, admin, server): nothing to scan.
  if public.fn_is_platform_admin() or not exists (select 1 from public.fn_contact_scope() s where not s.org_wide_read) then
    return;
  end if;
  v_regra := private.fn_regra_do_contacto(p_tabela);
  if v_regra is null then return; end if;
  return query execute format(
    'select id from public.%I where organization_id in (select s.organization_id from public.fn_contact_scope() s where not s.org_wide_read) and (%s) is not true',
    p_tabela, v_regra);
end $$;
revoke all on function private.fn_ids_escondidos(text) from public, anon;
grant execute on function private.fn_ids_escondidos(text) to authenticated, service_role;

-- Read, change and delete; inserting is left to the rules of today. Runs again after a module creates a table.
create or replace function public.fn_aplicar_contacto_escondido() returns void
language plpgsql set search_path = public as $$
declare t record; v_cmd text;
begin
  for t in
    select d.tabela, private.fn_regra_do_contacto(d.tabela) as regra
      from (select distinct p.tabela from private.fn_pendentes_do_contacto() p) d
      join pg_class c on c.relname = d.tabela and c.relnamespace = 'public'::regnamespace and c.relrowsecurity
     where has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'update')
        or has_table_privilege('authenticated', c.oid, 'delete')
  loop
    foreach v_cmd in array array['select', 'update', 'delete'] loop
      execute format('drop policy if exists contacto_escondido_%s on public.%I', v_cmd, t.tabela);
      execute format('create policy contacto_escondido_%s on public.%I as restrictive for %s to authenticated using (%s)',
        v_cmd, t.tabela, v_cmd, t.regra);
    end loop;
  end loop;
end $$;
revoke execute on function public.fn_aplicar_contacto_escondido() from public, anon, authenticated, service_role;

-- The contact itself asks the same question. One statement: between drop and create every reader would get nothing.
do $contacts$ begin
drop policy if exists tenant_isolation_contacts_read on public.contacts;
create policy tenant_isolation_contacts_read on public.contacts for select using (
  (select public.fn_is_platform_admin())
  -- Two branches so that a company without the restriction never pays for working out who is hidden.
  or (organization_id in (select s.organization_id from public.fn_contact_scope() s where s.org_wide_read))
  or (organization_id in (select s.organization_id from public.fn_contact_scope() s where not s.org_wide_read)
      and id not in (select e from private.fn_contactos_escondidos() e))
);
end $contacts$;

do $storage$ begin
  drop policy if exists "propostas: contacto escondido" on storage.objects;
  create policy "propostas: contacto escondido" on storage.objects as restrictive for select to authenticated
    using (bucket_id <> 'propostas' or name not in (select n from private.fn_pdfs_escondidos() n));
end $storage$;

-- Booking over an appointment the seller does not see is still refused: the times alone, never whose they are.
create or replace function public.fn_agenda_ocupacao_escondida(
  p_org uuid, p_dono uuid, p_de timestamptz, p_ate timestamptz, p_ignorar uuid default null
) returns table (starts_at timestamptz, ends_at timestamptz, status text)
language sql stable security definer set search_path = '' as $$
  select a.starts_at, a.ends_at, a.status::text from public.calendar_appointments a
   where a.organization_id = p_org
     and p_org in (select o from public.fn_user_org_ids() o)
     and a.id is distinct from p_ignorar
     and a.starts_at < p_ate and a.ends_at > p_de
     and (a.owner_user_id = p_dono or exists (select 1 from public.calendar_appointment_responsibles r
                                               where r.appointment_id = a.id and r.user_id = p_dono))
     and a.owner_user_id is distinct from (select auth.uid())
     and a.id not in (select m from private.fn_compromissos_meus() m)
     and (a.contact_id in (select e from private.fn_contactos_escondidos() e)
          or a.conversation_id in (select c from private.fn_conversas_escondidas() c))
$$;
revoke all on function public.fn_agenda_ocupacao_escondida(uuid, uuid, timestamptz, timestamptz, uuid) from public, anon;
grant execute on function public.fn_agenda_ocupacao_escondida(uuid, uuid, timestamptz, timestamptz, uuid) to authenticated, service_role;

-- The change door is a definer function: it asks too. Same refusal as for a colleague's appointment.
create or replace function public.fn_appointment_change(p_org uuid,p_id uuid,p_revision bigint,p_patch jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
begin
 if p_id is null and p_patch?'create_service_booking' then
  return public.fn_calendar_service_create_authenticated(p_org,p_revision,p_patch);
 end if;
  -- 9845: not on a hidden contact. Same refusal as for a colleague's appointment.
  if auth.uid() is not null and exists (
       select 1 from public.calendar_appointments a
        where a.organization_id = p_org and a.id = p_id and a.owner_user_id is distinct from auth.uid()
          and a.id not in (select m from private.fn_compromissos_meus() m)
          and (a.contact_id in (select e from private.fn_contactos_escondidos() e)
               or a.conversation_id in (select c from private.fn_conversas_escondidas() c))) then
    raise exception 'appointment_do_colega' using errcode = '42501';
  end if;
 return public.fn_appointment_change_core(p_org,p_id,p_revision,p_patch,false,null);
end $$;

-- The contact search answered with ids of hidden contacts: a phone number told whether a colleague had it.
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

revoke all on function public.fn_contatos_da_busca(uuid, text, text[], integer, boolean, uuid) from public, anon;
grant execute on function public.fn_contatos_da_busca(uuid, text, text[], integer, boolean, uuid) to authenticated, service_role;

-- The raw-body pass: a number shared with another record took the whole queued row, leaving e-mail and lid behind.
create or replace function public.fn_lgpd_esvaziar_arquivo_passo(p_ms integer default 3000, p_lote integer default 500)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_fim timestamptz := clock_timestamp() + make_interval(secs => greatest(p_ms, 100) / 1000.0);
  v_passagem public.lgpd_arquivo_passagem;
  v_org uuid; v_ddi text; v_chaves_de uuid;
  v_numeros jsonb; v_nacionais jsonb; v_emails jsonb; v_outros text[];
  v_vistas integer; v_tocadas integer; v_total integer := 0; v_recebido timestamptz; v_id uuid;
begin
  if not pg_try_advisory_xact_lock(hashtext('fn_lgpd_esvaziar_arquivo_passo')) then
    return jsonb_build_object('esvaziadas', 0, 'resta', false);   -- another run is at it
  end if;
  loop
    select * into v_passagem from public.lgpd_arquivo_passagem order by organization_id limit 1;
    if not found then
      select organization_id into v_org from public.lgpd_arquivo_a_esvaziar order by created_at limit 1;
      exit when v_org is null;
      update public.lgpd_arquivo_a_esvaziar set em_passagem = true where organization_id = v_org;
      -- A deleted duplicate that shares the number with a record still there keeps the other
      -- person's bodies: the number leaves the queued row. E-mail, lid and other numbers stay.
      update public.lgpd_arquivo_a_esvaziar f
         set telefone = null,
             telefones_extra = array(select t from unnest(f.telefones_extra) t
               where t <> all (array(select '+' || v from unnest(public.fn_telefone_variantes(f.telefone)) v)))
       where f.organization_id = v_org and f.em_passagem and f.so_sem_outra_ficha
         -- Two branches so that each one has its index: one lookup per queued number, never a walk over the records.
         and (exists (select 1 from public.contacts c
                       where c.organization_id = f.organization_id and c.is_merged_into is null and not c.is_anonymized
                         and c.phone_number = any (array(select '+' || v from unnest(public.fn_telefone_variantes(f.telefone)) v)))
           or exists (select 1 from public.contacts c
                       where c.organization_id = f.organization_id and c.is_merged_into is not null and not c.is_anonymized
                         and c.phone_number = any (array(select '+' || v from unnest(public.fn_telefone_variantes(f.telefone)) v))));
      insert into public.lgpd_arquivo_passagem (organization_id) values (v_org) returning * into v_passagem;
    end if;
    v_org := v_passagem.organization_id;

    if v_chaves_de is distinct from v_org then
      -- The country code of the company; null when the country is unknown, and then only full numbers match.
      select case coalesce(o.country, 'BR') when 'BR' then '55' when 'PT' then '351' end into v_ddi
        from public.organizations o where o.id = v_org;
      with numeros as materialized (
        select distinct regexp_replace(v, '\D', '', 'g') as n
          from public.lgpd_arquivo_a_esvaziar f, unnest(f.telefones_extra || f.telefone) t, unnest(public.fn_telefone_variantes(t)) v
         where f.organization_id = v_org and f.em_passagem),
      enderecos as materialized (
        select distinct e from public.lgpd_arquivo_a_esvaziar f, unnest(f.enderecos) e
         where f.organization_id = v_org and f.em_passagem)
      select coalesce((select jsonb_object_agg(k, true) from (
                         select n as k from numeros where length(n) >= 8
                         union select e from enderecos where e ~ '^\d+$') a), '{}'),
             coalesce((select jsonb_object_agg(substr(n, length(v_ddi) + 1), true) from numeros
                        where starts_with(n, v_ddi) and length(n) - length(v_ddi) >= 8), '{}'),
             coalesce((select jsonb_object_agg(e, true) from enderecos where e ~ '^[a-z0-9._%+''-]+@[a-z0-9.-]+\.[a-z]{2,}$'), '{}'),
             coalesce((select array_agg(e) from enderecos
                        where e !~ '^\d+$' and e !~ '^[a-z0-9._%+''-]+@[a-z0-9.-]+\.[a-z]{2,}$'), '{}')
        into v_numeros, v_nacionais, v_emails, v_outros;
      v_chaves_de := v_org;
    end if;

    with lote as materialized (
      select w.id, w.received_at, w.raw_body, w.status, w.error_message
        from public.webhook_events_log w
       where w.organization_id = v_org and w.received_at >= v_passagem.recebido_ate
         and (w.received_at, w.id) > (v_passagem.recebido_ate, v_passagem.id_ate)
         and w.archived_at is null and w.raw_body is not null
       order by w.received_at, w.id limit greatest(p_lote, 1)),
    achadas as (
      -- A delivery not processed yet is the only copy of other people's messages: flagged, emptied when it closes.
      select id, coalesce(status = 'received' or (status = 'error' and error_message like 'transitoria:%'), false) as pendente
        from lote
       where v_numeros || v_nacionais || v_emails <> '{}'::jsonb and public.fn_lgpd_corpo_cita(raw_body, v_numeros, v_nacionais, v_emails, v_outros)
          or cardinality(v_outros) > 0 and public.fn_lgpd_corpo_cita(raw_body, v_numeros, v_nacionais, v_emails, v_outros)),
    tocadas as (
      update public.webhook_events_log w
         set esvaziar_ao_fechar = true,
             raw_body       = case when a.pendente then w.raw_body end,
             payload_parsed = case when a.pendente then w.payload_parsed end,
             headers        = case when a.pendente then w.headers end,
             archived_at    = case when a.pendente then w.archived_at else now() end
        from achadas a where w.id = a.id returning 1)
    select (select count(*) from lote), (select count(*) from tocadas),
           (select received_at from lote order by received_at desc, id desc limit 1),
           (select id from lote order by received_at desc, id desc limit 1)
      into v_vistas, v_tocadas, v_recebido, v_id;
    v_total := v_total + v_tocadas;

    if v_vistas < greatest(p_lote, 1) then
      -- The pass reached the end: what it was looking for is not needed any more.
      delete from public.lgpd_arquivo_a_esvaziar where organization_id = v_org and em_passagem;
      delete from public.lgpd_arquivo_passagem where organization_id = v_org;
      v_chaves_de := null;
    else
      update public.lgpd_arquivo_passagem set recebido_ate = v_recebido, id_ate = v_id
       where organization_id = v_org returning * into v_passagem;
    end if;
    exit when clock_timestamp() >= v_fim;
  end loop;
  return jsonb_build_object('esvaziadas', v_total,
    'resta', exists (select 1 from public.lgpd_arquivo_a_esvaziar));
end $$;
create or replace function public.fn_proteger_modulo_provisionado() returns void
language plpgsql set search_path = public as $$
begin
  perform public.fn_proteger_tabelas_de_organizacao();
  perform public.fn_aplicar_travas_de_suporte();
  perform public.fn_fechar_privilegios_de_tabela();   -- before the next two: both skip server-only tables
  perform public.fn_apply_mfa_session_locks();
  perform public.fn_aplicar_papel_minimo();
  perform public.fn_aplicar_contacto_escondido();
end $$;
revoke execute on function public.fn_proteger_modulo_provisionado() from public, anon, authenticated, service_role;

select public.fn_aplicar_contacto_escondido();

notify pgrst, 'reload schema';
