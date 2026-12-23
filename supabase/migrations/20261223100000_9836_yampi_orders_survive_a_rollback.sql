-- manifest: Voltar para uma versão sem o conector da Yampi e atualizar outra vez deixava os pedidos dela como 'external' ('yampi:<id>'), e o aviso seguinte da loja gravava a mesma venda de novo (100 passava a 200). Os pedidos com as duas marcas que só o conector deixa (integração `yampi` na empresa e `payload.is_pix_pending`) voltam a 'yampi'; pedido da ponte própria do operador não é tocado. Onde o aviso já tinha gravado a segunda linha, as duas ficam como estão. Reaplicar não muda nada. O mesmo comando está no bloco `orders_external_provider_check` do `supabase/baseline.sql`.

do $yampi_volta$
begin
  -- The shorter list left by the rollback refuses 'yampi'.
  alter table public.orders
    drop constraint if exists orders_external_provider_check;

  -- Going back to a version without the Yampi connector turns its orders into
  -- 'external' (that version's shorter list). Without putting them back, the
  -- store's next webhook books the same sale again. Two marks only the connector
  -- leaves: its integration row and `is_pix_pending` (lib/yampi/payload.ts), so
  -- an order from an installation's own bridge is not touched.
  update public.orders o
     set external_provider = 'yampi', external_id = substr(o.external_id, 7)
   where o.external_provider = 'external' and o.external_id like 'yampi:%'
     and o.payload->>'platform' = 'yampi' and o.payload ? 'is_pix_pending'
     and exists (select 1 from public.tenant_integrations i
                  where i.organization_id = o.organization_id and i.provider = 'yampi')
     and not exists (select 1 from public.orders y
                      where y.organization_id = o.organization_id
                        and y.external_provider = 'yampi' and y.external_id = substr(o.external_id, 7));

  alter table public.orders
    add constraint orders_external_provider_check check (external_provider in (
      'nuvemshop', 'vtex', 'shopify', 'yampi', 'external'
    ));
end
$yampi_volta$;
