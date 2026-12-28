/**
 * J1 — money that is saved with no echo on the screen follows the company's own writing.
 *
 * A form shows what it understood before anyone saves. A sheet, a feed and a document read
 * by the AI do not: "1,300" went in as R$ 1.300,00 without a question. Here each reader gets
 * the company's currency and language, refuses what two conventions read differently, and
 * takes the other rows. The callers (routes, cron) are proved next to their own tests.
 */
import { describe, expect, it } from "vitest";

import { planejarRodada } from "@/lib/catalogo/feed";
import { lerPlanilha } from "@/lib/catalogo/planilha";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMAS, type Idioma } from "@/lib/i18n/idiomas";
import { lerPlanilhaDeLeads } from "@/lib/leads/planilha";
import { MOEDAS_SERVIDAS, type MoedaServida } from "@/lib/money";
import { confereCampoLido } from "@/lib/leads/proposta-de-campos-por-documento";
import { precoParaCentavos } from "@/lib/schemas/produtos";
import { centavosDe } from "@/lib/tabela-de-valores/planilha";
import { TEXTO_DO_MOTIVO } from "@/lib/tabela-de-valores/tipos";

type Company = { moeda: string; idioma: Idioma };
type Reader = (text: string, escrita: Company) => number | null;

/** One row under test and one plain row: the refused one never takes the other with it. */
const READERS: Record<string, Reader> = {
  "products sheet, price": (text, escrita) => {
    const r = lerPlanilha(`nome;preco\nQueijo;${text}\nPao;10\n`, undefined, { escrita });
    if ("erro" in r) throw new Error(r.erro);
    expect(r.produtos.at(-1)).toMatchObject({ nome: "Pao", preco_cents: 1000 });
    expect(r.produtos.length + r.erros.length).toBe(2);
    return r.produtos.length === 2 ? r.produtos[0]!.preco_cents : null;
  },
  "products sheet, cost": (text, escrita) => {
    const r = lerPlanilha(`nome;preco;custo\nQueijo;10;${text}\nPao;10;5\n`, undefined, { escrita });
    if ("erro" in r) throw new Error(r.erro);
    expect(r.produtos.length + r.erros.length).toBe(2);
    return r.produtos.length === 2 ? r.produtos[0]!.custo_cents! : null;
  },
  "deals sheet": (text, escrita) => {
    const r = lerPlanilhaDeLeads(`nome;valor\nAna;${text}\nBia;10\n`, undefined, null, escrita);
    if ("erro" in r) throw new Error(r.erro);
    expect(r.leads.at(-1)).toMatchObject({ title: "Bia", value_cents: 1000 });
    expect(r.leads.length + r.erros.length).toBe(2);
    return r.leads.length === 2 ? r.leads[0]!.value_cents : null;
  },
  "product feed": (text, escrita) => {
    const r = planejarRodada(
      [{ id: "A", nome: "Queijo", preco: text }, { id: "B", nome: "Pao", preco: "10" }],
      { existentes: [], ...escrita },
    );
    expect(r.criar.at(-1)).toMatchObject({ nome: "Pao", preco_cents: 1000 });
    expect(r.criar.length + r.errosPorItem.length).toBe(2);
    return r.criar.length === 2 ? r.criar[0]!.preco_cents : null;
  },
  "document read by the AI": (text, escrita) => {
    const r = confereCampoLido({ key: "v", label: "V", type: "currency" }, text, undefined, escrita);
    return r.ok ? Math.round((r.valor as number) * 100) : null;
  },
};

const COMPANIES: Array<[string, Company, Record<string, number | null>]> = [
  ["BRL in Portuguese", { moeda: "BRL", idioma: "pt-BR" }, { "1.300": 130000, "1,300": null, "45,375": null }],
  ["EUR in Portuguese", { moeda: "EUR", idioma: "pt-PT" }, { "1.300": 130000, "1,300": null, "1 300": 130000 }],
  ["EUR in French", { moeda: "EUR", idioma: "fr" }, { "1.300": 130000, "1,300": null, "1 300,50": 130050 }],
  ["USD in English", { moeda: "USD", idioma: "en" }, { "1,300": 130000, "1.300": null, "45.375": null }],
  // The dollar is also what a country without a served currency gets: the language decides.
  ["USD in Spanish (Argentina)", { moeda: "USD", idioma: "es" }, { "1.300": 130000, "1,300": null }],
  ["USD in Portuguese", { moeda: "USD", idioma: "pt-BR" }, { "1.300": 130000, "1,300": null }],
  // Mexico writes Spanish and groups with a comma: its currency says which Spanish it is.
  ["MXN in Spanish", { moeda: "MXN", idioma: "es" }, { "1,300": 130000, "1.300": null }],
  // English is what a company has when nobody chose a language: the currency decides (K1).
  ["EUR in English", { moeda: "EUR", idioma: "en" }, { "1.300": 130000, "1,300": null }],
  ["BRL in English", { moeda: "BRL", idioma: "en" }, { "1.300": 130000, "89.900": 8990000, "1,300": null }],
];

/** Nothing to guess: the same cents in every company. */
const CERTAIN: Record<string, number | null> = {
  "1.300,00": 130000, "1,300.00": 130000, "1300": 130000, "1300,5": 130050, "1300.50": 130050,
  "1.234.567,89": 123456789, "1,234,567.89": 123456789, "0,99": 99,
  "0,500": null, "1.5000": null, "15.00.0": null, abc: null,
};

describe.each(Object.entries(READERS))("%s", (_name, read) => {
  it.each(COMPANIES)("%s", (_company, escrita, expected) => {
    const texts = { ...CERTAIN, ...expected };
    expect(Object.fromEntries(Object.keys(texts).map((text) => [text, read(text, escrita)]))).toEqual(texts);
  });

  it("takes the company's own symbol and code, and no other currency's", () => {
    expect(read("R$ 1.300,00", { moeda: "BRL", idioma: "pt-BR" })).toBe(130000);
    expect(read("1.300,00 €", { moeda: "EUR", idioma: "pt-PT" })).toBe(130000);
    expect(read("US$ 1,300.00", { moeda: "USD", idioma: "en" })).toBe(130000);
    expect(read("1,300.00 USD", { moeda: "USD", idioma: "en" })).toBe(130000);
  });
});

/** What the version before this rule saved for these texts, in every language and currency. */
const BEFORE: Record<string, number> = {
  "1.300": 130000, "1,300": 130000, "89.900": 8990000, "1.300,50": 130050, "1,300.50": 130050,
};

/**
 * The only sign that still means thousands when it stands alone. The other one is refused, by
 * decision: "1,300" in reais may be 1.30 with a zero too many. `null` refuses both: the
 * language was chosen, and it says the opposite of the currency.
 */
const LONE_SIGN: Record<Idioma, Record<MoedaServida, "." | "," | null>> = {
  "pt-BR": { AOA: ".", BRL: ".", EUR: ".", USD: ".", MXN: null, PEN: null },
  "pt-PT": { AOA: ".", BRL: ".", EUR: ".", USD: ".", MXN: null, PEN: null },
  fr: { AOA: ".", BRL: ".", EUR: ".", USD: ".", MXN: null, PEN: null },
  nl: { AOA: ".", BRL: ".", EUR: ".", USD: ".", MXN: null, PEN: null },
  es: { AOA: ".", BRL: ".", EUR: ".", USD: ".", MXN: ",", PEN: "," },
  en: { AOA: ".", BRL: ".", EUR: ".", USD: ",", MXN: ",", PEN: "," },
};

const MARKS: Record<MoedaServida, string[]> = {
  AOA: ["Kz"], BRL: ["R$"], EUR: ["€"], MXN: ["$"], PEN: ["S/"], USD: ["US$", "$"],
};

describe("every served language and currency against what was saved before (K1)", () => {
  it.each(IDIOMAS.flatMap((idioma) => MOEDAS_SERVIDAS.map((moeda) => [idioma, moeda] as const)))(
    "%s, %s: the same cents, or a refusal that was decided",
    (idioma, moeda) => {
      for (const [text, before] of Object.entries(BEFORE)) {
        const lone = /^\d+([.,])\d{3}$/.exec(text)?.[1];
        const expected = lone && lone !== LONE_SIGN[idioma][moeda] ? null : before;
        const forms = [text, ...[...MARKS[moeda], moeda].flatMap((mark) => [`${mark} ${text}`, `${text} ${mark}`])];
        expect(forms.map((form) => [form, precoParaCentavos(form, { moeda, idioma })])).toEqual(
          forms.map((form) => [form, expected]),
        );
      }
    },
  );

  it("without a language the currency decides, and without a currency it is reais", () => {
    const read = (preco: string, company: Partial<Company>) =>
      planejarRodada([{ id: "A", nome: "Queijo", preco }], { existentes: [], ...company }).criar[0]?.preco_cents ?? null;
    expect([read("1.300", { moeda: "EUR" }), read("1,300", { moeda: "MXN" }), read("1,300", { moeda: "USD" })]).toEqual([
      130000, 130000, 130000,
    ]);
    expect([read("1.300", {}), read("1.300", { idioma: "en" }), read("1,300", { idioma: "en" })]).toEqual([130000, 130000, null]);
  });

  it("a sale price that two conventions read differently refuses the item: the full price never enters in its place", () => {
    const plan = (sale: string) =>
      planejarRodada([{ id: "A", title: "Queijo", price: "1.500,00 BRL", sale_price: sale }], {
        existentes: [], formato: "xml", moeda: "BRL", idioma: "pt-BR",
      });
    expect(plan("1.300 BRL").criar[0]?.preco_cents).toBe(130000);
    expect(plan("1,300 BRL").criar).toEqual([]);
    expect(plan("1,300 BRL").errosPorItem[0]?.motivo).toContain("1,300 BRL");
    // Not a price in any convention: the regular price, as before.
    expect(plan("consultar").criar[0]?.preco_cents).toBe(150000);
  });
});

describe("a sheet or a feed in another currency", () => {
  it.each(["products sheet, price", "deals sheet", "product feed"])("%s: dollars never enter as reais", (name) => {
    expect(READERS[name]!("29.90 USD", { moeda: "BRL", idioma: "pt-BR" })).toBeNull();
    expect(READERS[name]!("R$ 29,90", { moeda: "EUR", idioma: "pt-PT" })).toBeNull();
  });
});

describe("a number is not a text", () => {
  it.each(COMPANIES)("the JSON feed's 45.375 is 45.38: %s", (_company, escrita) => {
    const cents = (preco: number) =>
      planejarRodada([{ id: "A", nome: "Queijo", preco }], { existentes: [], ...escrita }).criar[0]?.preco_cents ?? null;
    expect([45.375, 1.3, 1300, 89.9, 0, -5].map(cents)).toEqual([4538, 130, 130000, 8990, 0, null]);
  });
});

describe("the refused row shows how to write it, in the importer's language", () => {
  const refusals = (idioma: Idioma): Record<string, string> => {
    const t = (text: string) => traduzir(text, idioma);
    const product = (row: string) => {
      const r = lerPlanilha(`nome;preco;custo\n${row}\n`, t);
      return "erro" in r ? r.erro : r.erros[0]!.motivo;
    };
    const deals = lerPlanilhaDeLeads("nome;valor\nAna;abc\n", t);
    return {
      price: product("Queijo;abc;1"),
      cost: product("Queijo;10;abc"),
      deal: "erro" in deals ? deals.erro : deals.erros[0]!.motivo,
      feed: planejarRodada([{ id: "A", nome: "Queijo", preco: "abc" }], { existentes: [], t }).errosPorItem[0]!.motivo,
      "values table": t(TEXTO_DO_MOTIVO.valor_invalido),
    };
  };

  it.each(IDIOMAS)("%s: written the way that language writes money, and read back by every company", (idioma) => {
    const parts = new Intl.NumberFormat(idioma, { minimumFractionDigits: 2, useGrouping: "always" }).formatToParts(5499);
    const sign = (type: string) => parts.find((p) => p.type === type)!.value.replace(/\s/g, " ");
    // Portugal writes both "5 499,00" and "5.499,00"; the text shared with Brazil has the point.
    const group = idioma === "pt-PT" ? "." : sign("group");
    for (const [where, message] of Object.entries(refusals(idioma))) {
      const example = (/\d.\d{3}.\d{2}/.exec(message)?.[0] ?? "").replace(/\s/g, " ");
      expect([where, example[1], example[5]]).toEqual([where, group, sign("decimal")]);
      const cents = Number(example.replace(/\D/g, ""));
      for (const [, escrita] of COMPANIES) expect(precoParaCentavos(example, escrita)).toBe(cents);
      expect(centavosDe(example)).toBe(cents);
    }
  });
});
