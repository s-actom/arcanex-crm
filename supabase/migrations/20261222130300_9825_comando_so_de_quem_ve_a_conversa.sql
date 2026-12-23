-- manifest: **`comando_da_conversa` and `automatico_da_conversa` answer only about a conversation the caller can see.** Both were `security definer` and trusted the row they were handed.
--
-- The public computed fields become SECURITY INVOKER wrappers: when the current role is the session one, they ask
-- `fn_sessao_ve_a_conversa` first. Inside a `security definer` function (transfer, client portfolio) the current role
-- is the owner and the server keeps its answer. The bodies move, unchanged, to the `_da_linha` definer functions
-- (issue #1571: no RLS re-evaluation per row). The parameter stays UNNAMED, so PostgREST exposes none of them at /rpc.
--
-- The check re-reads the real row by id (a hand-built row with another organization, contact or number gets NULL) and
-- applies the branches of the `conversations_select` policy. The caller's scope is computed once per statement: the
-- helpers behind it cost about 0.4 ms each, which per row would undo issue #1571. The memo lives in a transaction GUC,
-- the same trust level as `request.jwt.claims`, which is where `auth.uid()` reads the caller from.
-- Mirrored in the `supabase/baseline.sql` appendix.

create or replace function public.fn_sessao_ve_a_conversa(public.conversations)
returns boolean
language plpgsql stable security definer
set search_path = public
as $ve$
declare
  v_chave text := md5(statement_timestamp()::text || coalesce(current_setting('request.jwt.claims', true), '')
                      || coalesce(current_setting('request.jwt.claim.sub', true), ''));
  v_escopo jsonb := nullif(current_setting('arcanex.escopo_conversas', true), '')::jsonb;
  v_linha record;
begin
  if v_escopo is null or v_escopo->>'chave' is distinct from v_chave then
    select jsonb_build_object(
             'chave', v_chave,
             'plataforma', public.fn_is_platform_admin(),
             'membro', coalesce(jsonb_agg(s.organization_id), '[]'),
             'tudo', coalesce(jsonb_agg(s.organization_id) filter (where s.org_wide_read), '[]'),
             'sem_dono', coalesce(jsonb_agg(s.organization_id) filter (where s.sees_unassigned), '[]'),
             'setores', (select coalesce(jsonb_agg(t.organization_id::text || ':' || t.sector_id::text), '[]')
                           from public.fn_conversation_sector_scope() t))
      into v_escopo
      from public.fn_conversation_scope() s;
    perform set_config('arcanex.escopo_conversas', v_escopo::text, true);
  end if;

  select c.organization_id, c.contact_id, c.channel_session_id, c.assigned_to_user_id, c.sector_id
    into v_linha from public.conversations c where c.id = $1.id;
  if not found
     or v_linha.organization_id is distinct from $1.organization_id
     or v_linha.contact_id is distinct from $1.contact_id
     or v_linha.channel_session_id is distinct from $1.channel_session_id then
    return false;
  end if;

  if (v_escopo->>'plataforma')::boolean
     or v_escopo->'tudo' ? v_linha.organization_id::text
     or (v_linha.assigned_to_user_id = auth.uid() and v_escopo->'membro' ? v_linha.organization_id::text)
     or (v_linha.assigned_to_user_id is null and v_escopo->'sem_dono' ? v_linha.organization_id::text) then
    return true;
  end if;

  -- Participant and sector branches, both closed to personal contacts, as in the policy.
  return (exists (select 1 from public.conversation_participants cp
                   where cp.conversation_id = $1.id and cp.organization_id = v_linha.organization_id
                     and cp.user_id = auth.uid() and cp.left_at is null)
          or coalesce(v_escopo->'setores' ? (v_linha.organization_id::text || ':' || v_linha.sector_id::text), false))
     and not exists (select 1 from public.contacts pc
                      where pc.id = v_linha.contact_id and pc.organization_id = v_linha.organization_id and pc.is_personal);
end
$ve$;

create or replace function public.fn_comando_da_conversa_da_linha(public.conversations)
returns text
language sql
stable
security definer
set search_path = public
as $comando$
  select case
    -- Dono, fim e trava decidem ANTES (`fn_comando_da_conversa`) e não passam
    -- pelas perguntas abaixo: elas só alcançam o `automatico`, o único comando
    -- que promete alguém respondendo.
    when base.comando <> 'automatico' then base.comando
    when not public.fn_org_tem_automatico($1.organization_id) then 'ninguem'
    when not public.fn_automatico_da_conversa(
           $1.organization_id,
           $1.channel_session_id,
           $1.contact_id
         )
    then 'aguardando'
    else 'automatico'
  end
  from (
    select
      public.fn_comando_da_conversa(
        $1.status,
        $1.assigned_to_user_id,
        $1.bot_silenced_until,
        -- O bit da LINHA (contato_trava_humano), não subconsulta a contacts:
        -- a migration 0645 moveu a trava para a conversa justamente para
        -- acabar com duas consultas por linha (issue #2739).
        $1.contato_trava_humano,
        false,
        now(),
        coalesce($1.is_group, false)
      ) as comando
  ) as base;
$comando$;

create or replace function public.fn_automatico_da_conversa_da_linha(public.conversations)
returns boolean
language sql
stable
security definer
set search_path = public
as $campo$
  select public.fn_automatico_da_conversa(
    $1.organization_id,
    $1.channel_session_id,
    $1.contact_id
  );
$campo$;

-- B1: same question as before, in plpgsql. It runs once per row of the count by command, and a sql function with a
-- SET clause re-initialises on every call (measured, 50k rows: 0.9 s of the total).
create or replace function public.fn_org_tem_automatico(p_organization_id uuid)
returns boolean language plpgsql stable security invoker set search_path = public as $org$
begin
  return exists (select 1 from public.ai_agents a
                  where a.organization_id = p_organization_id and a.archived_at is null
                    and a.paused_at is null and a.published_version_id is not null);
end
$org$;

create or replace function public.comando_da_conversa(public.conversations)
returns text
language plpgsql stable security invoker
set search_path = public
as $guarda$
begin
  -- plpgsql, not sql: a sql function re-initialises what it calls on every row (measured, 50k rows: 3.4 s, 2.3 s).
  if current_user not in ('authenticated', 'anon') or public.fn_sessao_ve_a_conversa($1) then
    return public.fn_comando_da_conversa_da_linha($1);
  end if;
  return null;
end
$guarda$;

create or replace function public.automatico_da_conversa(public.conversations)
returns boolean
language plpgsql stable security invoker
set search_path = public
as $guarda$
begin
  -- plpgsql, not sql: a sql function re-initialises what it calls on every row (measured, 50k rows: 3.4 s, 2.3 s).
  if current_user not in ('authenticated', 'anon') or public.fn_sessao_ve_a_conversa($1) then
    return public.fn_automatico_da_conversa_da_linha($1);
  end if;
  return null;
end
$guarda$;

revoke execute on function public.fn_sessao_ve_a_conversa(public.conversations) from public, anon;
grant  execute on function public.fn_sessao_ve_a_conversa(public.conversations) to authenticated, service_role;
revoke execute on function public.fn_comando_da_conversa_da_linha(public.conversations) from public, anon;
grant  execute on function public.fn_comando_da_conversa_da_linha(public.conversations) to authenticated, service_role;
revoke execute on function public.fn_automatico_da_conversa_da_linha(public.conversations) from public, anon;
grant  execute on function public.fn_automatico_da_conversa_da_linha(public.conversations) to authenticated, service_role;
revoke execute on function public.comando_da_conversa(public.conversations) from public, anon;
grant  execute on function public.comando_da_conversa(public.conversations) to authenticated, service_role;
revoke execute on function public.automatico_da_conversa(public.conversations) from public, anon;
grant  execute on function public.automatico_da_conversa(public.conversations) to authenticated, service_role;

notify pgrst, 'reload schema';
