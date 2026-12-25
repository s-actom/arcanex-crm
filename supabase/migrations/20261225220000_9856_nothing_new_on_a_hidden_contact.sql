-- manifest: **Nobody links new data to a contact hidden from them.** With each seller seeing only their own contacts, a colleague's contact could still receive a call, a proposal, a phone or a note by naming its id, and an own task or appointment could be pointed at it afterwards. Reading was already closed; nothing changes for managers nor for companies without that option.
-- 9856 - nothing new on a hidden contact
-- Creating is refused on every record that points at a hidden contact, not only on the four that give a hold on it.
-- The history of the deal stays out: it records what the person has just done, a deal they handed over included.
create or replace function public.fn_aplicar_contacto_escondido() returns void
language plpgsql set search_path = public as $$
declare t record; v_cmd text; v_regra text; v_read text;
begin
  if current_setting('arcanex.adiar_regra_do_contacto', true) = 'on' then return; end if;
  for t in
    select d.tabela
      from (select distinct p.tabela from private.fn_pendentes_do_contacto() p) d
      join pg_class c on c.relname = d.tabela and c.relnamespace = 'public'::regnamespace and c.relrowsecurity
     where has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'insert')
        or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete')
  loop
    -- 9852: one rule for reading, changing and deleting; working it out is what costs.
    v_read := private.fn_regra_do_contacto(t.tabela);
    foreach v_cmd in array array['select', 'insert', 'update', 'delete'] loop
      v_regra := null;
      if (v_cmd = 'select' or exists (
            select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.tabela and p.permissive = 'PERMISSIVE'
               and p.cmd in (upper(v_cmd), 'ALL') and p.roles && array['public', 'authenticated']::name[]))
         and (v_cmd <> 'insert' or t.tabela <> 'crm_lead_activities') then
        v_regra := case v_cmd when 'insert' then private.fn_ligacoes_do_contacto(t.tabela) else v_read end;
        -- A wanted rule that comes out empty would drop the policy without a word.
        if v_regra is null then raise exception 'contacto_escondido: empty rule for % (%)', t.tabela, v_cmd; end if;
      end if;
      perform private.fn_repor_politica(t.tabela, 'contacto_escondido_' || v_cmd, v_cmd,
        case when v_cmd <> 'insert' then v_regra end, case when v_cmd = 'insert' then v_regra end);
    end loop;
  end loop;
end $$;
revoke execute on function public.fn_aplicar_contacto_escondido() from public, anon, authenticated, service_role;

-- Whoever holds a task or an appointment keeps it, whatever its contact, so the rule for changing cannot tell a
-- link that was already there from a new one. This asks only about the link that changes.
-- Runs as its owner because a session cannot enter the private schema; who is asking still comes from the token.
create or replace function public.fn_ligacao_a_contacto_escondido() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_novo jsonb := to_jsonb(new); v_antigo jsonb := to_jsonb(old);
begin
  if not exists (select 1 from private.fn_orgs_restritas()) then return new; end if;
  if (v_novo ->> 'contact_id' is distinct from v_antigo ->> 'contact_id'
      and (v_novo ->> 'contact_id')::uuid in (select e from private.fn_contactos_escondidos() e))
     or (v_novo ->> 'lead_id' is distinct from v_antigo ->> 'lead_id'
      and (v_novo ->> 'lead_id')::uuid in (select e from private.fn_negocios_escondidos() e))
     or (v_novo ->> 'conversation_id' is distinct from v_antigo ->> 'conversation_id'
      and (v_novo ->> 'conversation_id')::uuid in (select e from private.fn_conversas_escondidas() e)) then
    raise exception 'contacto_escondido' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.fn_ligacao_a_contacto_escondido() from public, anon, authenticated, service_role;

drop trigger if exists trg_ligacao_a_contacto_escondido on public.crm_tasks;
create trigger trg_ligacao_a_contacto_escondido before update on public.crm_tasks
  for each row when (current_user in ('authenticated', 'anon')
    and (old.contact_id is distinct from new.contact_id or old.lead_id is distinct from new.lead_id))
  execute function public.fn_ligacao_a_contacto_escondido();

drop trigger if exists trg_ligacao_a_contacto_escondido on public.calendar_appointments;
create trigger trg_ligacao_a_contacto_escondido before update on public.calendar_appointments
  for each row when (current_user in ('authenticated', 'anon')
    and (old.contact_id is distinct from new.contact_id or old.conversation_id is distinct from new.conversation_id))
  execute function public.fn_ligacao_a_contacto_escondido();

select public.fn_aplicar_contacto_escondido();

notify pgrst, 'reload schema';
