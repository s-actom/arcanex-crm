/**
 * Anonymising a person unlinks their orders, so whatever they wrote in the free keys of `orders.payload` has to
 * leave BEFORE the link goes. The order and its amounts stay. One order per store.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { tratarFila } from "./lgpd-fila";

const LOJAS = ["nuvemshop", "vtex", "shopify", "yampi", "external"];

describe.each([
  ["anonymize button", "a1", "botao"],
  ["LGPD request", "a2", "pedido"],
])("%s", (_caminho, prefixo, via) => {
  const O = `${prefixo}eeeeee-0000-4000-8000-000000000001`;
  const id = (n: number) => `${prefixo}eeeeee-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const telefone = `+55119876543${prefixo === "a1" ? "21" : "22"}`;
  const nacional = telefone.slice(3);
  const pedidos = () =>
    sql(`select external_provider || '|' || total_cents || '|' || currency || '|' || external_id || '|' || coalesce(contact_id::text,'-') || '|' || payload::text
           from public.orders where organization_id = '${O}' order by external_provider`)
      .trim()
      .split("\n");

  const meus = () => pedidos().filter((p) => !p.includes("|so-chaves|"));

  beforeAll(() => {
    const payload = JSON.stringify({
      customer: { email: "rita.moura@invariant.test" },
      nota: "enviar recibo para rita.moura@invariant.test",
      observacoes: [`ligar ${nacional}`, "entregar a Rita Moura"],
      campos: { "rita.moura@invariant.test": "sim" },
      itens: [{ sku: "ABC-1", preco: "49,90" }],
      cupao: "NATAL",
    });
    sql(`
      insert into public.organizations (id, slug, legal_name, display_name) values ('${O}','encomendas-${prefixo}','E','E');
      insert into auth.users (id, email) values ('${id(2)}','admin-${prefixo}@invariant.test');
      insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${id(2)}','${O}','admin', now());
      insert into public.contacts (id, organization_id, name, display_name, email, phone_number)
        values ('${id(3)}','${O}','Rita Moura','Rita Moura','rita.moura@invariant.test','${telefone}');
      ${LOJAS.map(
        (loja) => `insert into public.orders (organization_id, external_provider, external_id, status, total_cents, currency, ordered_at, contact_id, payload)
          values ('${O}','${loja}','n-${loja}','paid',4990,'BRL',now(),'${id(3)}','${payload}');`,
      ).join("\n")}
    `);
    sql(`insert into public.orders (organization_id, external_provider, external_id, status, total_cents, currency, ordered_at, contact_id, payload)
          values ('${O}','external','so-chaves','paid',100,'BRL',now(),'${id(3)}','{"cupao":"NATAL","customer":{"n":1},"customer_name":"x","customer_email":"x","customer_phone":"x","shipping_address":"x","billing_address":"x","contact_identification":"x"}');`);
    if (via === "botao") {
      const claims = JSON.stringify({ sub: id(2), session_id: id(4), aal: "aal1", role: "authenticated" });
      sql(`begin; set local role authenticated; select set_config('request.jwt.claims', '${claims}', true);
           select public.fn_lgpd_anonymize_contact('${O}','${id(3)}'); commit;`);
    } else {
      sql(`select public.fn_lgpd_cascade_redact_contact('${O}','${id(3)}',null);`);
    }
    sql(`update public.event_log set status='done' where organization_id='${O}' and status in ('pending','processing');`);
    tratarFila();
  });

  it("keeps every order with its amounts, unlinked", () => {
    expect(meus().map((p) => p.split("|").slice(0, 5).join("|"))).toEqual(
      [...LOJAS].sort().map((loja) => `${loja}|4990|BRL|n-${loja}|-`),
    );
  });

  it("still removes the seven fixed keys from an order that never mentions the person", () => {
    expect(sql(`select payload::text from public.orders where organization_id = '${O}' and external_id = 'so-chaves'`).trim()).toBe(
      '{"cupao": "NATAL"}',
    );
  });

  it("removes the person's e-mail, phone and name from the free keys and keeps the rest", () => {
    for (const linha of meus()) {
      expect(linha).not.toContain("rita.moura@invariant.test");
      expect(linha).not.toContain(nacional);
      expect(linha).not.toContain("Rita Moura");
      expect(linha).toContain("ABC-1");
      expect(linha).toContain("49,90");
      expect(linha).toContain("NATAL");
    }
  });
});
