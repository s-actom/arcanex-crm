-- manifest: **Organizations created in European Portuguese get a European Portuguese pipeline** (the trigger only knew pt-BR and es and sent every other locale to English). Existing organizations are untouched; idempotent, mirrored in the baseline appendix.
create or replace function public.fn_seed_default_pipeline_for_org() returns trigger
    language plpgsql
    set search_path to 'public', 'pg_temp'
    as $$
declare
  v_pipeline_id uuid;
  v_locale text := coalesce(new.locale, 'en');
  v_name text;
  v_words jsonb;
  v_stages text[];
begin
  if v_locale = 'pt-BR' then
    v_name := 'Pedidos';
    v_words := jsonb_build_object('lead','Contato','lead_plural','Contatos','deal','Negócio','deal_plural','Negócios','won','Ganho','lost','Perdido','stage','Etapa','stage_plural','Etapas');
    v_stages := array['Carrinho abandonado','Aguardando pagamento','Pago','Em separação','Enviado','Entregue','Pós-venda','Cancelado'];
  elsif v_locale = 'pt-PT' then
    v_name := 'Encomendas';
    v_words := jsonb_build_object('lead','Contacto','lead_plural','Contactos','deal','Negócio','deal_plural','Negócios','won','Ganho','lost','Perdido','stage','Etapa','stage_plural','Etapas');
    v_stages := array['Carrinho abandonado','A aguardar pagamento','Pago','Em preparação','Enviado','Entregue','Pós-venda','Cancelado'];
  elsif v_locale = 'es' then
    v_name := 'Pedidos';
    v_words := jsonb_build_object('lead','Cliente','lead_plural','Clientes','deal','Pedido','deal_plural','Pedidos','won','Pagado','lost','Cancelado','stage','Etapa','stage_plural','Etapas');
    v_stages := array['Carrito abandonado','Esperando pago','Pagado','En preparación','Enviado','Entregado','Posventa','Cancelado'];
  else
    -- A locale without a translation gets English, on purpose.
    v_name := 'Orders';
    v_words := jsonb_build_object('lead','Customer','lead_plural','Customers','deal','Order','deal_plural','Orders','won','Paid','lost','Cancelled','stage','Stage','stage_plural','Stages');
    v_stages := array['Abandoned cart','Awaiting payment','Paid','Processing','Shipped','Delivered','After-sales','Cancelled'];
  end if;

  insert into public.crm_pipelines (organization_id, name, slug, is_default, position, vocabulary)
  values (new.id, v_name, 'pedidos', true, 1000, v_words)
  returning id into v_pipeline_id;

  -- Slugs, order and won/lost are the same in every language; only the names change.
  insert into public.crm_stages (organization_id, pipeline_id, name, slug, position, is_won, is_lost)
  select new.id, v_pipeline_id, v_stages[t.ord], t.slug, t.ord * 1000, t.slug = 'pago', t.slug = 'cancelado'
    from unnest(array['carrinho_abandonado','aguardando_pagamento','pago','em_separacao','enviado','entregue','pos_venda','cancelado']) with ordinality as t(slug, ord);
  return new;
end$$;
