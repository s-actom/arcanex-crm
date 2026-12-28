import { describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

// A new organization is born with its default pipeline in its own language. Only the words
// change between languages: slugs, order and the won/lost flags are the same everywhere.

const LANGUAGES = [
  { locale: "en", name: "Orders", lead: "Customer", first: "Abandoned cart", last: "Cancelled" },
  { locale: "pt-BR", name: "Pedidos", lead: "Contato", first: "Carrinho abandonado", last: "Cancelado" },
  { locale: "pt-PT", name: "Encomendas", lead: "Contacto", first: "Carrinho abandonado", last: "Cancelado" },
  { locale: "es", name: "Pedidos", lead: "Cliente", first: "Carrito abandonado", last: "Cancelado" },
  { locale: "fr", name: "Commandes", lead: "Client", first: "Panier abandonné", last: "Annulé" },
  { locale: "nl", name: "Bestellingen", lead: "Klant", first: "Verlaten winkelwagen", last: "Geannuleerd" },
  { locale: "tr", name: "Siparişler", lead: "Müşteri", first: "Terk edilen sepet", last: "İptal edildi" },
  { locale: "zh-CN", name: "订单", lead: "客户", first: "购物车未结算", last: "已取消" },
  { locale: "zh", name: "订单", lead: "客户", first: "购物车未结算", last: "已取消" },
  // No translation: English, chosen on purpose.
  { locale: "de", name: "Orders", lead: "Customer", first: "Abandoned cart", last: "Cancelled" },
] as const;

const SEED = `
  select p.name || '|' || p.slug || '|' || (p.vocabulary->>'lead') || '|'
      || (array_agg(s.name order by s.position))[1] || '|'
      || (array_agg(s.name order by s.position desc))[1] || '|'
      || string_agg(s.slug || ':' || s.is_won::int || s.is_lost::int, ',' order by s.position)
    from public.crm_pipelines p
    join public.crm_stages s on s.pipeline_id = p.id
    join public.organizations o on o.id = p.organization_id
   where o.slug = 'language-probe'
   group by p.name, p.slug, p.vocabulary`;

const insert = (locale: string) => `
  insert into public.organizations (slug, legal_name, display_name, locale)
  values ('language-probe', 'Probe', 'Probe', '${locale}');`;

function seeded(locale: string, then = "") {
  const out = sql(`begin; ${insert(locale)} ${then} ${SEED}; rollback;`);
  const rows = out.split("\n").filter((l) => l.includes("|"));
  expect(rows, "one default pipeline").toHaveLength(1);
  const [name, slug, lead, first, last, shape] = lastLine(rows[0]!).split("|");
  return { name, slug, lead, first, last, shape };
}

describe("default pipeline language", () => {
  it.each(LANGUAGES)("$locale", ({ locale, name, lead, first, last }) => {
    const got = seeded(locale);
    expect(got).toMatchObject({ name, slug: "pedidos", lead, first, last });
    expect(got.shape).toBe(seeded("en").shape);
  });

  it("an organization that already exists keeps its pipeline when its language changes", () => {
    const got = seeded("en", "update public.organizations set locale = 'fr' where slug = 'language-probe';");
    expect(got).toMatchObject({ name: "Orders", first: "Abandoned cart" });
  });
});
