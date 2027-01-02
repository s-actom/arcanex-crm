-- manifest: Add orders.buyer_phone_mark (per-organization HMAC of normalized buyer phone), server-only compute function, immutability/invalidation/anonymization trigger, lookup index, Yampi order mark persistence, and LGPD erasure/deletion invalidation.
-- ---- order buyer phone mark (migration 9866) ----
-- Matches customer order lookups in AI conversations to the channel-verified phone
-- without storing raw buyer phone numbers on orders.

alter table public.orders
  add column if not exists buyer_phone_mark text;

comment on column public.orders.buyer_phone_mark is
  'Per-organization HMAC-SHA256 hex digest of the canonical E.164 buyer phone, or ''invalidated'' if a conflicting phone arrived later; cleared on anonymization.';

create index if not exists idx_orders_org_buyer_phone_mark_ordered_at
  on public.orders (organization_id, buyer_phone_mark, ordered_at desc)
  where buyer_phone_mark is not null and buyer_phone_mark <> 'invalidated';

-- Computes the per-organization HMAC mark for an explicit E.164 phone number (+ and country code).
-- Reuses fn_telefone_canonico for Brazilian 9th-digit normalization and private.fn_oauth_key() for the key.
-- Returns NULL when input lacks '+', is not valid E.164, or when no installation key is configured.
create or replace function public.fn_order_buyer_phone_mark(
  p_organization_id uuid,
  p_phone text
)
returns text
language plpgsql
volatile
security definer
set search_path = public, private, extensions, pg_temp
as $$
declare
  v_raw text;
  v_canon text;
  v_key text;
begin
  if p_organization_id is null then
    return null;
  end if;

  v_raw := btrim(coalesce(p_phone, ''));
  if left(v_raw, 1) <> '+' then
    return null;
  end if;

  v_canon := public.fn_telefone_canonico(v_raw);
  if v_canon is null or v_canon !~ '^\+[1-9][0-9]{7,14}$' then
    return null;
  end if;

  v_key := private.fn_oauth_key();
  if v_key is null or length(v_key) < 32 then
    return null;
  end if;

  return encode(
    extensions.hmac(
      convert_to('order_buyer_phone:v1:' || p_organization_id::text || ':' || v_canon, 'UTF8'),
      convert_to(v_key, 'UTF8'),
      'sha256'
    ),
    'hex'
  );
end
$$;
revoke all on function public.fn_order_buyer_phone_mark(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_order_buyer_phone_mark(uuid, text) to service_role;

-- Controls creation, preservation, permanent invalidation on conflicting phone,
-- and clearing on anonymization or LGPD deletion for orders.buyer_phone_mark.
create or replace function public.fn_orders_maintain_buyer_phone_mark()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_old text;
  v_new text;
begin
  -- Anonymization prevails over any mark.
  if new.is_anonymized then
    new.buyer_phone_mark := null;
    return new;
  end if;

  if tg_op = 'UPDATE' and old.is_anonymized then
    new.buyer_phone_mark := null;
    return new;
  end if;

  -- LGPD redaction (fn_lgpd_redigir sets lgpd.a_redigir = '1') removes any usable
  -- buyer_phone_mark on directly linked orders, including rows surviving deletion.
  if tg_op = 'UPDATE' and current_setting('lgpd.a_redigir', true) = '1' then
    new.buyer_phone_mark := 'invalidated';
    new.updated_at := now();
    return new;
  end if;

  v_new := nullif(btrim(coalesce(new.buyer_phone_mark, '')), '');

  if tg_op = 'INSERT' then
    new.buyer_phone_mark := v_new;
    return new;
  end if;

  v_old := nullif(btrim(coalesce(old.buyer_phone_mark, '')), '');

  -- Permanent invalidation cannot be overwritten by later updates.
  if v_old = 'invalidated' or v_new = 'invalidated' then
    new.buyer_phone_mark := 'invalidated';
    return new;
  end if;

  -- An initially empty mark accepts the first valid mark.
  if v_old is null then
    new.buyer_phone_mark := v_new;
    return new;
  end if;

  -- An empty/null phone update never erases a valid mark (keeps v1.4.0 writes compatible).
  if v_new is null then
    new.buyer_phone_mark := v_old;
    return new;
  end if;

  -- A conflicting phone permanently invalidates both old and new correspondence.
  if v_new <> v_old then
    new.buyer_phone_mark := 'invalidated';
  else
    new.buyer_phone_mark := v_old;
  end if;

  return new;
end
$$;
revoke execute on function public.fn_orders_maintain_buyer_phone_mark() from public, anon, authenticated, service_role;

drop trigger if exists trg_orders_buyer_phone_mark on public.orders;
create trigger trg_orders_buyer_phone_mark
  before insert or update on public.orders
  for each row
  execute function public.fn_orders_maintain_buyer_phone_mark();

update public.orders
   set buyer_phone_mark = null
 where is_anonymized
   and buyer_phone_mark is not null;

-- Yampi order writer now records buyer_phone_mark inside the existing lock and
-- retries on concurrent first-time insert collisions.
create or replace function public.fn_yampi_gravar_pedido(
  p_org uuid,
  p_external_id text,
  p_referencia timestamptz,
  p_telefone text,
  p_email text,
  p_contato uuid,
  p_operacional jsonb,
  p_pessoal jsonb
)
returns jsonb language plpgsql volatile
set search_path = public, pg_temp as $$
declare
  v_pedido public.orders;
  v_op public.orders := jsonb_populate_record(null::public.orders, coalesce(p_operacional, '{}'::jsonb));
  v_pe public.orders := jsonb_populate_record(null::public.orders, coalesce(p_pessoal, '{}'::jsonb));
  v_pessoal boolean;
  v_vinculo_apagado boolean;
  v_sobrevivente uuid := p_contato;
  v_acima uuid;
  v_marca text;
  v_tentativas int := 0;
begin
  -- Ficha absorvida: a trava da SOBREVIVENTE vem antes da dela, a ordem da
  -- cascata (que trava a sobrevivente, vira a ficha e só então, na recursão,
  -- trava as absorvidas). Na ordem inversa, as duas esperariam uma à outra.
  for v_i in 1..5 loop
    select c.is_merged_into into v_acima
      from public.contacts c
     where c.organization_id = p_org and c.id = v_sobrevivente;
    exit when v_acima is null;
    v_sobrevivente := v_acima;
  end loop;
  if v_sobrevivente is not null and v_sobrevivente is distinct from p_contato then
    perform public.fn_service_lock(p_org, v_sobrevivente);
  end if;
  if p_contato is not null then
    perform public.fn_service_lock(p_org, p_contato);
  end if;
  perform pg_advisory_xact_lock_shared(public.fn_lgpd_chave_da_marca(p_org));

  loop
    v_tentativas := v_tentativas + 1;
    select * into v_pedido from public.orders
     where organization_id = p_org and external_provider = 'yampi' and external_id = p_external_id
     for update;

    v_pessoal := p_pessoal is not null
      and not coalesce(v_pedido.is_anonymized, false)
      and not public.fn_lgpd_titular_apagado_desde(p_org, p_referencia, p_telefone, p_email)
      and (p_contato is null or exists (
        select 1 from public.contacts c
         where c.organization_id = p_org and c.id = p_contato and not c.is_anonymized));

    v_marca := case when v_pessoal then public.fn_order_buyer_phone_mark(p_org, p_telefone) end;

    if v_pedido.id is null then
      begin
        insert into public.orders (
          organization_id, external_provider, external_id, status, total_cents, currency,
          payment_method, fulfillment_status, ordered_at, updated_at_remote,
          contact_id, customer_external_id, payload, tracking_code, buyer_phone_mark)
        values (
          p_org, 'yampi', p_external_id, v_op.status, v_op.total_cents, coalesce(v_op.currency, 'BRL'),
          v_op.payment_method, v_op.fulfillment_status, v_op.ordered_at, v_op.updated_at_remote,
          case when v_pessoal then p_contato end,
          case when v_pessoal then v_pe.customer_external_id end,
          coalesce(v_op.payload, '{}'::jsonb),
          case when v_pessoal then v_pe.tracking_code end,
          v_marca);
        exit;
      exception when unique_violation then
        if v_tentativas >= 2 then
          raise;
        end if;
        continue;
      end;
    elsif v_pessoal then
      update public.orders set
        status = v_op.status, total_cents = v_op.total_cents, currency = coalesce(v_op.currency, currency),
        payment_method = v_op.payment_method, fulfillment_status = v_op.fulfillment_status,
        ordered_at = v_op.ordered_at, updated_at_remote = v_op.updated_at_remote, updated_at = now(),
        payload = coalesce(v_op.payload, payload),
        contact_id = p_contato, customer_external_id = v_pe.customer_external_id,
        tracking_code = v_pe.tracking_code,
        buyer_phone_mark = v_marca
       where id = v_pedido.id;
      exit;
    else
      -- Suprimido: o operacional muda. A linha sem contato perde o pessoal e não
      -- ganha marca (é um pedido sem contato como os outros). A linha ainda ligada
      -- a um contato já anonimizado (a cascata não a alcançou) é tratada como a
      -- cascata a trataria: perde o pessoal e é marcada. A ligada a outro contato
      -- vivo não é tocada no pessoal.
      v_vinculo_apagado := v_pedido.contact_id is not null and exists (
        select 1 from public.contacts c
         where c.organization_id = p_org and c.id = v_pedido.contact_id and c.is_anonymized);
      update public.orders set
        status = v_op.status, total_cents = v_op.total_cents, currency = coalesce(v_op.currency, currency),
        payment_method = v_op.payment_method, fulfillment_status = v_op.fulfillment_status,
        ordered_at = v_op.ordered_at, updated_at_remote = v_op.updated_at_remote, updated_at = now(),
        payload = coalesce(v_op.payload, payload),
        is_anonymized = is_anonymized or v_vinculo_apagado,
        contact_id = case when v_pedido.contact_id is null or v_vinculo_apagado then null else contact_id end,
        customer_external_id = case when v_pedido.contact_id is null or v_vinculo_apagado then null else customer_external_id end,
        tracking_code = case when v_pedido.contact_id is null or v_vinculo_apagado then null else tracking_code end,
        buyer_phone_mark = case
          when is_anonymized or v_vinculo_apagado then null
          when v_pedido.contact_id is null and buyer_phone_mark is not null then 'invalidated'
          else buyer_phone_mark
        end
       where id = v_pedido.id;
      exit;
    end if;
  end loop;

  return jsonb_build_object('pessoal', v_pessoal, 'previo', v_pedido.id is not null);
end $$;
revoke execute on function public.fn_yampi_gravar_pedido(uuid, text, timestamptz, text, text, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.fn_yampi_gravar_pedido(uuid, text, timestamptz, text, text, uuid, jsonb, jsonb) to service_role;

-- LGPD erasure and deletion invalidation for loose and other-contact orders sharing a phone mark.
-- Collects only explicit E.164 phones (+ and country code) from primary, contact_phones,
-- and absorbed contacts in the same organization, matching fn_order_buyer_phone_mark.
-- Never infers a country code from the organization's country and never stores plaintext phones.
create or replace function private.fn_lgpd_invalidar_marcas_pedidos(
  p_org uuid,
  p_contatos uuid[],
  p_telefones_brutos text[],
  p_so_fundidas_com_data boolean,
  p_item uuid
)
returns void
language plpgsql
security definer
set search_path = public, private, extensions, pg_temp
as $$
declare
  v_escopo uuid[];
  v_tels_e164 text[];
  v_marcas text[];
  v_probe text;
begin
  if p_org is null or coalesce(cardinality(p_contatos), 0) = 0 then
    return;
  end if;

  with recursive alcance (id) as (
    select x from unnest(p_contatos) as x where x is not null
    union
    select c.id
      from public.contacts c
      join alcance a on c.is_merged_into = a.id
     where c.organization_id = p_org
       and (not p_so_fundidas_com_data or c.merged_at is not null)
  )
  select coalesce(array_agg(distinct id) filter (where id is not null), '{}'::uuid[])
    into v_escopo
    from alcance;

  if cardinality(v_escopo) = 0 then
    return;
  end if;

  with brutos as (
    select unnest(coalesce(p_telefones_brutos, '{}'::text[])) as tel
    union all
    select c.phone_number
      from public.contacts c
     where c.organization_id = p_org
       and c.id = any (v_escopo)
       and c.phone_number is not null
    union all
    select cp.phone_number
      from public.contact_phones cp
     where cp.organization_id = p_org
       and cp.contact_id = any (v_escopo)
       and cp.phone_number is not null
  ), canonicos as (
    select distinct public.fn_telefone_canonico(btrim(tel)) as e164
      from brutos
     where left(btrim(coalesce(tel, '')), 1) = '+'
  )
  select coalesce(array_agg(e164), '{}'::text[])
    into v_tels_e164
    from canonicos
   where e164 is not null
     and e164 ~ '^\+[1-9][0-9]{7,14}$';

  if cardinality(v_tels_e164) = 0 then
    return;
  end if;

  -- Serialize against concurrent store writes (same lock order as fn_yampi_gravar_pedido).
  perform pg_advisory_xact_lock(public.fn_lgpd_chave_da_marca(p_org));

  -- Distinguish "no surviving marked orders to check" from "cannot compute mark without key".
  if not exists (
    select 1
      from public.orders o
     where o.organization_id = p_org
       and not o.is_anonymized
       and o.buyer_phone_mark is not null
       and o.buyer_phone_mark <> 'invalidated'
       and (o.contact_id is null or o.contact_id <> all (v_escopo))
  ) then
    return;
  end if;

  v_probe := public.fn_order_buyer_phone_mark(p_org, v_tels_e164[1]);
  if v_probe is null then
    -- Encryption key is unavailable: key-independent erasure continues, no plaintext
    -- phone is persisted, and the queue item cannot close as completed.
    if p_item is not null then
      update public.lgpd_apagamentos_pendentes
         set last_error = 'buyer_phone_mark_key_unavailable'
       where id = p_item
         and organization_id = p_org;
    end if;
    return;
  end if;

  select coalesce(array_agg(distinct m), '{}'::text[])
    into v_marcas
    from (
      select public.fn_order_buyer_phone_mark(p_org, t) as m
        from unnest(v_tels_e164) as t
    ) x
   where m is not null and m <> 'invalidated';

  if cardinality(v_marcas) = 0 then
    return;
  end if;

  with alvos as (
    select o.id
      from public.orders o
     where o.organization_id = p_org
       and not o.is_anonymized
       and o.buyer_phone_mark is not null
       and o.buyer_phone_mark <> 'invalidated'
       and o.buyer_phone_mark = any (v_marcas)
       and (o.contact_id is null or o.contact_id <> all (v_escopo))
     order by o.id
     for update
  )
  update public.orders o
     set buyer_phone_mark = 'invalidated',
         updated_at = now()
    from alvos
   where o.id = alvos.id;
end
$$;
revoke all on function private.fn_lgpd_invalidar_marcas_pedidos(uuid, uuid[], text[], boolean, uuid) from public, anon, authenticated, service_role;

-- Preserves the key-outage sentinel across stages 1..10 of lgpd_apagamentos_pendentes
-- so key-independent cleanup finishes, then refuses to close as completed at stage 11.
create or replace function private.fn_lgpd_segurar_marca_sem_chave()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if old.status = 'pendente' and old.last_error = 'buyer_phone_mark_key_unavailable' then
    if new.etapa >= 11 then
      new.etapa := 10;
      new.cursor_id := null;
      new.antigo := false;
      new.fichas := '[]'::jsonb;
      new.status := 'falhado';
      new.last_error := 'buyer_phone_mark_key_unavailable';
    else
      new.last_error := 'buyer_phone_mark_key_unavailable';
    end if;
  end if;
  return new;
end
$$;
revoke all on function private.fn_lgpd_segurar_marca_sem_chave() from public, anon, authenticated, service_role;

create or replace function private.fn_lgpd_avisar_marca_sem_chave()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.fn_lgpd_avisar_apagamento(new.id, 'critical');
  return null;
end
$$;
revoke all on function private.fn_lgpd_avisar_marca_sem_chave() from public, anon, authenticated, service_role;

drop trigger if exists trg_lgpd_segurar_marca_sem_chave on public.lgpd_apagamentos_pendentes;
create trigger trg_lgpd_segurar_marca_sem_chave
  before update on public.lgpd_apagamentos_pendentes
  for each row
  execute function private.fn_lgpd_segurar_marca_sem_chave();

drop trigger if exists trg_lgpd_avisar_marca_sem_chave on public.lgpd_apagamentos_pendentes;
create trigger trg_lgpd_avisar_marca_sem_chave
  after update on public.lgpd_apagamentos_pendentes
  for each row
  when (
    new.status = 'falhado'
    and old.status is distinct from 'falhado'
    and new.last_error = 'buyer_phone_mark_key_unavailable'
  )
  execute function private.fn_lgpd_avisar_marca_sem_chave();

-- Anonymisation trigger: invalidate matching loose/other-contact buyer_phone_mark rows
-- while primary, contact_phones, and absorbed contacts are still readable.
create or replace function public.fn_lgpd_ficha_anonimizada()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_item uuid;
  v_fichas jsonb := public.fn_lgpd_fichas(old.organization_id, jsonb_build_array(to_jsonb(old)));
begin
  v_item := public.fn_lgpd_enfileirar(old.organization_id, v_fichas, 'anonimizar');
  perform private.fn_lgpd_invalidar_marcas_pedidos(
    old.organization_id,
    array[old.id],
    case when old.phone_number is not null then array[old.phone_number] else '{}'::text[] end,
    true,
    v_item
  );
  -- The cascade unlinks the orders before COMMIT, where nothing can find them any more:
  -- their free keys are cleaned now, while still linked. The order and its values stay.
  update orders o set payload = public.fn_lgpd_sem_identificadores(o.payload,
      array(select jsonb_array_elements_text(v_fichas -> 0 -> 'telefones'))
        || array_remove(array[v_fichas -> 0 ->> 'email', v_fichas -> 0 ->> 'nome'], null))
   where o.organization_id = old.organization_id and o.contact_id = old.id and o.payload is not null;
  -- The cascade queues the photo before the flip.
  insert into lgpd_ficheiros_do_apagamento (item_id, organization_id, bucket, object_path)
  select v_item, q.organization_id, q.bucket, q.object_path from storage_redaction_queue q
   where q.organization_id = old.organization_id and q.object_path = old.avatar_storage_path
  on conflict do nothing;
  -- Sent copies have no link column: matched to this person's own messages, now.
  perform public.fn_lgpd_apagar_copias_enviadas(new.organization_id, new.id);
  return null;
end;
$$;
revoke all on function public.fn_lgpd_ficha_anonimizada() from public, anon, authenticated, service_role;

-- Pre-deletion preparation: invalidate matching buyer_phone_mark rows before deletion removes references.
create or replace function public.fn_lgpd_preparar_exclusao(p_org uuid, p_contatos uuid[])
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_fichas jsonb := public.fn_lgpd_fichas(p_org, (
    select jsonb_agg(jsonb_build_object('id', x.id, 'person_id', c.person_id, 'is_merged_into', c.is_merged_into,
                                        'name', c.name, 'phone_number', c.phone_number, 'email', c.email))
      from unnest(p_contatos) x(id) left join contacts c on c.organization_id = p_org and c.id = x.id));
  v_item uuid;
begin
  -- A standing appointment or a reservation: its foreign key refuses the deletion, by name, so there is nothing to prepare.
  if exists (select 1 from calendar_appointments where organization_id = p_org and contact_id = any (p_contatos)
              and (status <> 'cancelled' or service_occurrence_id is not null)) then return; end if;
  v_item := public.fn_lgpd_enfileirar(p_org, v_fichas, 'excluir', true);
  perform private.fn_lgpd_invalidar_marcas_pedidos(p_org, p_contatos, '{}'::text[], false, v_item);
  perform public.fn_lgpd_redigir(p_org, v_fichas, (select ids from lgpd_apagamentos_pendentes where id = v_item),
                                 'Contato anonimizado', false);
end;
$$;
revoke all on function public.fn_lgpd_preparar_exclusao(uuid, uuid[]) from public, anon, authenticated, service_role;

-- Direct/bulk deletion trigger: also invalidates matching buyer_phone_mark rows before FKs act.
create or replace function public.fn_lgpd_fichas_apagadas()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
  v_item uuid;
  v_ids uuid[];
  v_absorvidas uuid[];
  v_suporte jsonb;
begin
  if old.id is distinct from (select a.id from apagadas a limit 1) then return null; end if;
  for r in
    select a.organization_id, array_agg(a.id) as ids,
           array_agg(a.phone_number) filter (where a.phone_number is not null) as telefones_brutos,
           jsonb_agg(jsonb_build_object('id', a.id, 'person_id', a.person_id, 'is_merged_into', a.is_merged_into,
                                        'name', a.name, 'phone_number', a.phone_number, 'email', a.email)) as linhas
      from apagadas a
     -- A company being deleted takes everything with it.
     where exists (select 1 from organizations o where o.id = a.organization_id)
     group by a.organization_id
  loop
    r.linhas := public.fn_lgpd_fichas(r.organization_id, r.linhas);
    -- Records these absorbed hold the same people: they go too, or the foreign key would
    -- bring them back to the lists with name and number.
    v_absorvidas := array(select id from contacts
                           where organization_id = r.organization_id and is_merged_into = any (r.ids));

    v_ids := public.fn_lgpd_ids_das_fichas(r.organization_id, r.linhas);
    -- Prepared by this transaction: the record is gone now, and what was linked meanwhile joins it.
    v_item := null;
    update lgpd_apagamentos_pendentes
       set exige_exclusao = false, ids = array(select distinct unnest(ids || v_ids))
     where organization_id = r.organization_id and exige_exclusao and ids @> r.ids
    returning id into v_item;
    if v_item is null then
      v_item := public.fn_lgpd_enfileirar(r.organization_id, r.linhas, 'excluir', false, v_ids);
    end if;
    perform set_config('lgpd.apagamento', v_item::text, true);
    perform private.fn_lgpd_invalidar_marcas_pedidos(
      r.organization_id, r.ids, coalesce(r.telefones_brutos, '{}'::text[]), false, v_item
    );
    perform public.fn_lgpd_redigir(r.organization_id, r.linhas, v_ids, 'Contato anonimizado', true);
    -- The photo, as the anonymisation does it: only a path this product gives to a record's photo.
    perform public.fn_fila_de_remocao_de_arquivo(a.organization_id, null, 'whatsapp-media', a.avatar_storage_path)
       from apagadas a
      where a.organization_id = r.organization_id
        and (a.avatar_storage_path = a.organization_id || '/avatars/' || a.id || '.jpg'
             or a.avatar_storage_path ~ ('^' || a.organization_id
                  || '/avatars/manual/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg)$'));

    -- One entry per deletion a person asked for, in the same transaction. A signed-in
    -- user deleting a record never touches the entries that were there.
    if auth.uid() is not null and pg_trigger_depth() = 1 then
      v_suporte := public.fn_support_context();
      if v_suporte ->> 'organization_id' is distinct from r.organization_id::text then
        v_suporte := null;
      end if;
      insert into api_audit_log
        (organization_id, actor_user_id, action, resource_type, resource_id, request_id,
         acting_as_platform_admin, metadata)
      select r.organization_id, auth.uid(), 'contact.deleted', 'contact', x.id,
        nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-request-id',
        v_suporte is not null and v_suporte ->> 'agency_id' is null,
        jsonb_build_object('actor_type', 'user') || coalesce(jsonb_strip_nulls(jsonb_build_object(
          'support_session_id', v_suporte -> 'id', 'support_access_mode', v_suporte -> 'access_mode',
          'support_auth_session_id', v_suporte -> 'auth_session_id', 'agency_id', v_suporte -> 'agency_id')),
          '{}'::jsonb)
        from unnest(r.ids) x(id);
    end if;

    if cardinality(v_absorvidas) > 0 then
      perform public.fn_lgpd_preparar_exclusao(r.organization_id, v_absorvidas);
      -- What fn_apagar_contato_com_historico does for the record itself: a merge leaves
      -- the absorbed conversation in place when both had one on the same channel.
      update calendar_appointments set contact_id = null, conversation_id = null
       where organization_id = r.organization_id and contact_id = any (v_absorvidas)
         and status = 'cancelled' and service_occurrence_id is null;
      delete from messages where organization_id = r.organization_id and contact_id = any (v_absorvidas);
      delete from conversations where organization_id = r.organization_id and contact_id = any (v_absorvidas);
      delete from contacts where organization_id = r.organization_id and id = any (v_absorvidas);
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function public.fn_lgpd_fichas_apagadas() from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
