-- manifest: **Fresh organizations get English pipeline and vocabulary by default; pt-BR/es keep their names.** The trigger now keys off `organizations.locale`. Existing organizations are untouched. This mirrors the baseline function and is safe to re-apply.
CREATE OR REPLACE FUNCTION "public"."fn_seed_default_pipeline_for_org"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public', 'pg_temp'
    AS $$
declare
  v_pipeline_id uuid;
  v_position numeric := 1000;
  v_locale text := coalesce(new.locale, 'en');
  r record;
begin
  if v_locale = 'pt-BR' then
    insert into public.crm_pipelines (organization_id, name, slug, is_default, position) values (new.id, 'Pedidos', 'pedidos', true, 1000) returning id into v_pipeline_id;
    for r in select * from (values ('Carrinho abandonado','carrinho_abandonado',false,false),('Aguardando pagamento','aguardando_pagamento',false,false),('Pago','pago',true,false),('Em separação','em_separacao',false,false),('Enviado','enviado',false,false),('Entregue','entregue',false,false),('Pós-venda','pos_venda',false,false),('Cancelado','cancelado',false,true)) as t(stage_name,stage_slug,won,lost) loop
      insert into public.crm_stages (organization_id,pipeline_id,name,slug,position,is_won,is_lost) values (new.id,v_pipeline_id,r.stage_name,r.stage_slug,v_position,r.won,r.lost);
      v_position := v_position + 1000;
    end loop;
    update public.organizations set vocabulary = jsonb_build_object('lead','Cliente','lead_plural','Clientes','deal','Pedido','deal_plural','Pedidos','won','Pago','lost','Cancelado','stage','Etapa','stage_plural','Etapas') where id = new.id;
  elsif v_locale = 'es' then
    insert into public.crm_pipelines (organization_id, name, slug, is_default, position) values (new.id, 'Pedidos', 'pedidos', true, 1000) returning id into v_pipeline_id;
    for r in select * from (values ('Carrito abandonado','carrinho_abandonado',false,false),('Esperando pago','aguardando_pagamento',false,false),('Pagado','pago',true,false),('En preparación','em_separacao',false,false),('Enviado','enviado',false,false),('Entregado','entregue',false,false),('Posventa','pos_venda',false,false),('Cancelado','cancelado',false,true)) as t(stage_name,stage_slug,won,lost) loop
      insert into public.crm_stages (organization_id,pipeline_id,name,slug,position,is_won,is_lost) values (new.id,v_pipeline_id,r.stage_name,r.stage_slug,v_position,r.won,r.lost);
      v_position := v_position + 1000;
    end loop;
    update public.organizations set vocabulary = jsonb_build_object('lead','Cliente','lead_plural','Clientes','deal','Pedido','deal_plural','Pedidos','won','Pagado','lost','Cancelado','stage','Etapa','stage_plural','Etapas') where id = new.id;
  else
    insert into public.crm_pipelines (organization_id, name, slug, is_default, position) values (new.id, 'Orders', 'pedidos', true, 1000) returning id into v_pipeline_id;
    for r in select * from (values ('Abandoned cart','carrinho_abandonado',false,false),('Awaiting payment','aguardando_pagamento',false,false),('Paid','pago',true,false),('Processing','em_separacao',false,false),('Shipped','enviado',false,false),('Delivered','entregue',false,false),('After-sales','pos_venda',false,false),('Cancelled','cancelado',false,true)) as t(stage_name,stage_slug,won,lost) loop
      insert into public.crm_stages (organization_id,pipeline_id,name,slug,position,is_won,is_lost) values (new.id,v_pipeline_id,r.stage_name,r.stage_slug,v_position,r.won,r.lost);
      v_position := v_position + 1000;
    end loop;
    update public.organizations set vocabulary = jsonb_build_object('lead','Customer','lead_plural','Customers','deal','Order','deal_plural','Orders','won','Paid','lost','Cancelled','stage','Stage','stage_plural','Stages') where id = new.id;
  end if;
  return new;
end$$;
