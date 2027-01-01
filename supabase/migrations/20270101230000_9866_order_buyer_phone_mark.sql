-- manifest: Add orders.buyer_phone_mark (per-organization HMAC of normalized buyer phone), server-only compute function, immutability/invalidation/anonymization trigger, lookup index, and Yampi order mark persistence.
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
-- and clearing on anonymization for orders.buyer_phone_mark.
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

notify pgrst, 'reload schema';
