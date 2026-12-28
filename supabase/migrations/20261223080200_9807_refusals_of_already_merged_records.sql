-- manifest: **Records merged before 9805 keep their block and refusals.** Once per installation, each record that stayed from a merge receives the block and every refusal of the records merged into it (`is_merged_into`). Nothing is deleted and no grant is inherited. A marker in `platform_config` keeps an update from running it again, so a later manual unblock stays. Mirrored in the appendix of `supabase/baseline.sql`.

-- 9807_refusals_of_already_merged_records
do $$
declare
  v_marca constant text := 'BACKFILL_9807_MERGED_CONTACTS';
  v_bloqueadas integer;
  v_recusas integer;
  v_atendimento integer;
begin
  if exists (select 1 from public.platform_config where chave = v_marca) then
    return;
  end if;

  update public.contacts p
     set is_blocked = true, blocked_reason = s.blocked_reason, blocked_at = s.blocked_at
    from (
      select distinct on (c.organization_id, c.is_merged_into)
             c.organization_id, c.is_merged_into as id, c.blocked_reason, c.blocked_at
        from public.contacts c
       where c.is_merged_into is not null and c.is_blocked
       order by c.organization_id, c.is_merged_into, c.blocked_at, c.created_at, c.id
    ) as s
   where p.organization_id = s.organization_id and p.id = s.id
     and not p.is_blocked and p.is_merged_into is null and not p.is_anonymized
     -- Somebody a person unblocked after the merge stays unblocked.
     and not exists (
       select 1 from public.api_audit_log a
        where a.organization_id = p.organization_id and a.resource_id = p.id
          and a.action = 'contact.unblocked'
          and a.created_at > coalesce(
            (select max(m.merged_at) from public.contacts m
              where m.organization_id = p.organization_id and m.is_merged_into = p.id),
            '-infinity'::timestamptz)
     );
  get diagnostics v_bloqueadas = row_count;

  -- A refusal is `declined_at` or `granted: false` (lib/lgpd/recusa-registrada.ts). The
  -- refusal the record already has stays as it is.
  update public.contacts p
     set consent = case when jsonb_typeof(p.consent) = 'object' then p.consent else '{}'::jsonb end || s.recusas
    from (
      select r.organization_id, r.id, jsonb_object_agg(r.finalidade, r.recusa) as recusas
        from (
          select distinct on (c.organization_id, c.is_merged_into, e.key)
                 c.organization_id, c.is_merged_into as id, e.key as finalidade, e.value as recusa
            from public.contacts c
            join public.contacts fica
              on fica.organization_id = c.organization_id and fica.id = c.is_merged_into
            cross join lateral jsonb_each(
              case when jsonb_typeof(c.consent) = 'object' then c.consent else '{}'::jsonb end
            ) as e
           where e.key <> 'automated_service'
             and jsonb_typeof(e.value) = 'object'
             and (
               e.value -> 'granted' is not distinct from 'false'::jsonb
               or coalesce(e.value -> 'declined_at', 'null'::jsonb)
                    not in ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)
             )
             and not (
               coalesce(fica.consent -> e.key -> 'granted', 'null'::jsonb) = 'false'::jsonb
               or coalesce(fica.consent -> e.key -> 'declined_at', 'null'::jsonb)
                    not in ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)
             )
           order by c.organization_id, c.is_merged_into, e.key, c.created_at, c.id
        ) as r
       group by r.organization_id, r.id
    ) as s
   where p.organization_id = s.organization_id and p.id = s.id
     and p.is_merged_into is null and not p.is_anonymized;
  get diagnostics v_recusas = row_count;

  -- The refusal of automated service has its own rule (same as step 6c of the merge).
  update public.contacts p
     set force_human = true,
         consent = jsonb_set(
           case when jsonb_typeof(p.consent) = 'object' then p.consent else '{}'::jsonb end,
           '{automated_service}', s.recusa),
         ai_authorized_at = null,
         ai_authorized_reason = null
    from (
      select distinct on (c.organization_id, c.is_merged_into)
             c.organization_id, c.is_merged_into as id, c.consent -> 'automated_service' as recusa
        from public.contacts c
       where c.is_merged_into is not null
         and jsonb_typeof(c.consent) = 'object'
         and coalesce(jsonb_typeof(c.consent -> 'automated_service'), 'null') <> 'null'
         and not (
           jsonb_typeof(c.consent -> 'automated_service') = 'object'
           and c.consent -> 'automated_service' -> 'granted' is not distinct from 'true'::jsonb
           and coalesce(c.consent -> 'automated_service' -> 'declined_at', 'null'::jsonb)
                 in ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)
         )
       order by c.organization_id, c.is_merged_into, c.created_at, c.id
    ) as s
   where p.organization_id = s.organization_id and p.id = s.id
     and p.is_merged_into is null and not p.is_anonymized
     and coalesce(jsonb_typeof(p.consent -> 'automated_service'), 'null') = 'null';
  get diagnostics v_atendimento = row_count;

  insert into public.platform_config (chave, valor, eh_segredo, semeado_do_env)
  values (v_marca, now()::text, false, false)
  on conflict (chave) do nothing;
  raise notice '9807: % blocked, % given refusals, % refusing automated service',
    v_bloqueadas, v_recusas, v_atendimento;
end;
$$;
