import { describe, it, expect } from "vitest";

import {
  parseReaisToCents,
  formatCentsBRL,
  formatCents,
  MOEDAS_SERVIDAS,
  MOEDA_PADRAO,
  simboloDaMoeda,
  formatValorDoNegocio,
  somaPorMoeda,
  formatSomaPorMoeda,
  lerPrecoSolto,
  exemploDeValor,
} from "./money";
import { IDIOMAS } from "./i18n/idiomas";

describe("parseReaisToCents", () => {
  it("lê ponto como decimal quando o grupo final não é de milhar", () => {
    // O defeito que originou este arquivo: "249.90" virava 2499000 centavos
    // (R$ 24.990,00) porque todo ponto era descartado como separador de milhar.
    expect(parseReaisToCents("249.90")).toBe(24990);
    expect(parseReaisToCents("1234.5")).toBe(123450);
    expect(parseReaisToCents("0.99")).toBe(99);
  });

  it("lê vírgula como decimal (pt-BR)", () => {
    expect(parseReaisToCents("249,90")).toBe(24990);
    expect(parseReaisToCents("1.234,56")).toBe(123456);
    expect(parseReaisToCents("1.234.567,89")).toBe(123456789);
  });

  it("trata ponto seguido de 3 dígitos como milhar", () => {
    expect(parseReaisToCents("1.234")).toBe(123400);
    expect(parseReaisToCents("1.234.567")).toBe(123456700);
  });

  it("aceita o formato en quando o último separador é o ponto", () => {
    expect(parseReaisToCents("1,234.56")).toBe(123456);
  });

  it("lê número simples", () => {
    expect(parseReaisToCents("250")).toBe(25000);
    expect(parseReaisToCents(" 250 ")).toBe(25000);
  });

  it("devolve null para o que não é valor", () => {
    expect(parseReaisToCents("")).toBeNull();
    expect(parseReaisToCents("abc")).toBeNull();
    expect(parseReaisToCents("R$ 10")).toBeNull();
    expect(parseReaisToCents("-5")).toBeNull();
  });
});

/**
 * ⚠️ O SEPARADOR DECIMAL É FATO DA MOEDA, NÃO DO FORMULÁRIO (#3331).
 *
 * Medido numa instalação real, organização com `currency = USD`: quem digitava
 * `1,300` no campo de moeda do funil tinha **1,30** gravado — porque o parser
 * não sabia a moeda e tratava a vírgula como decimal, que é a regra do pt-BR.
 * Em en-US a vírgula é separador de MILHAR: eram mil e trezentos dólares.
 *
 * O que a moeda decide é o PAPEL de cada sinal, e o papel vem do MESMO `Intl`
 * que escreve o preço em `formatCents` (decimal de USD/MXN é «.», de BRL/EUR/
 * AOA é «,»). O que NÃO muda com a moeda: a régua de três dígitos do grupo de
 * milhar, que é o que desambigua o sinal solitário nas duas convenções.
 */
describe("parseReaisToCents — o separador vem da MOEDA da organização (#3331)", () => {
  it("⭐ dólar: '1,300' são mil e trezentos, não um e trinta", () => {
    expect(parseReaisToCents("1,300", "USD")).toBe(130000);
  });

  it("dólar: '1,234.56' são mil duzentos e trinta e quatro e cinquenta e seis", () => {
    expect(parseReaisToCents("1,234.56", "USD")).toBe(123456);
  });

  it("real: '1.300' continua mil e trezentos (nada muda para quem já usa)", () => {
    expect(parseReaisToCents("1.300", "BRL")).toBe(130000);
  });

  it("real: '1.234,56' continua mil duzentos e trinta e quatro e cinquenta e seis", () => {
    expect(parseReaisToCents("1.234,56", "BRL")).toBe(123456);
  });

  /**
   * A MESMA string lida nas duas moedas: é a prova de que quem decide deixou
   * de ser o formulário.
   */
  it("⭐ a mesma string muda de leitura conforme a moeda", () => {
    expect(parseReaisToCents("1,300", "BRL")).toBeNull();
    expect(parseReaisToCents("1,300", "USD")).toBe(130000);
  });

  /**
   * Euro entra pelo mesmo caminho, e não por uma tabela nova: em pt-PT o
   * milhar é espaço, e quem usa espaço também lê o ponto como milhar.
   */
  it("euro (pt-PT): o ponto também é milhar, e a vírgula com três casas é recusada", () => {
    expect(parseReaisToCents("1.300", "EUR")).toBe(130000);
    expect(parseReaisToCents("1,300", "EUR")).toBeNull();
  });

  /**
   * ⚠️ O CASO AMBÍGUO — o que este conserto resolve e o que ele NÃO resolve.
   *
   * `1,30` numa organização em dólar: vírgula com DOIS dígitos depois não é
   * grupo de milhar em convenção nenhuma (o grupo tem sempre três dígitos, em
   * en-US e em pt-BR) e também não é o decimal da moeda. Não existe leitura
   * en-US para este texto; a única leitura VÁLIDA em alguma convenção é a
   * decimal — 1,30 dólares, 130 centavos. É a leitura escolhida, e ela é a
   * mesma que o parser já fazia antes do conserto (nada piora para quem
   * digitou assim).
   *
   * O que NÃO fica resolvido, de propósito: se a pessoa queria dizer 130
   * dólares e digitou a vírgula por hábito, o parser não adivinha — o eco
   * embaixo do campo (`LeituraDoValor`) escreve o valor entendido antes de
   * salvar, que é onde esse engano aparece; e `130` ou `1.30` saem certos.
   */
  it("⭐ ambiguidade declarada: '1,30' em dólar é decimal (e o eco mostra isso)", () => {
    expect(parseReaisToCents("1,30", "USD")).toBe(130);
    expect(parseReaisToCents("1,30", "BRL")).toBe(130);
    // Três casas não existem em real: ou é milhar em inglês, ou é engano. Era lido
    // como um e trinta em silêncio; agora é recusado com mensagem.
    expect(parseReaisToCents("1,300", "BRL")).toBeNull();
  });

  it("sem moeda, a régua é a de sempre (o padrão é o real)", () => {
    expect(parseReaisToCents("1.234")).toBe(123400);
    expect(parseReaisToCents("249,90")).toBe(24990);
    expect(parseReaisToCents("1,234.56")).toBe(123456);
    expect(MOEDA_PADRAO).toBe("BRL");
  });

  it("sinal repetido é sempre milhar, em qualquer moeda", () => {
    expect(parseReaisToCents("1.234.567", "USD")).toBe(123456700);
    expect(parseReaisToCents("1,234,567", "USD")).toBe(123456700);
    expect(parseReaisToCents("1.234.567", "BRL")).toBe(123456700);
    expect(parseReaisToCents("1,234,567", "BRL")).toBe(123456700);
  });

  it("moeda que o Intl recusa cai na régua do padrão, sem lançar", () => {
    expect(() => parseReaisToCents("1.300", "BR")).not.toThrow();
    expect(parseReaisToCents("1.300", "BR")).toBe(130000);
    expect(parseReaisToCents("1.300", "")).toBe(130000);
  });
});

/**
 * H5 — "15.000" may never be recorded as 15.00, whoever writes it and in whatever currency.
 * The writer's language decides the sign, and the currency's own convention counts too: a
 * Mexican writer uses Spanish, whose generic convention is Spain's, and groups with a comma.
 */
describe("parseReaisToCents — the writer's language", () => {
  const EVERY = IDIOMAS.flatMap((idioma) => MOEDAS_SERVIDAS.map((moeda) => [idioma, moeda] as const));
  const COMMA_LANGUAGES: readonly string[] = ["en", "zh-CN"];
  const COMMA_CURRENCIES: readonly string[] = ["USD", "MXN", "PEN"];

  it.each(EVERY)("%s in %s: what no convention reads in two ways", (idioma, moeda) => {
    const read = (text: string) => parseReaisToCents(text, moeda, idioma);
    // Thousands with a space (three kinds) or with two signs; pasted values included.
    for (const text of ["15000", "15 000", "15\u00a0000", "15\u202f000", "15.000,00", "15,000.00", " 15 000,00 "])
      expect([text, read(text)]).toEqual([text, 1500000]);
    for (const text of ["1.234.567", "1,234,567", "1 234 567", "1.234.567,00", "1,234,567.00"])
      expect([text, read(text)]).toEqual([text, 123456700]);
    for (const text of ["249,90", "249.90"]) expect([text, read(text)]).toEqual([text, 24990]);
    for (const text of ["1,5", "1.5"]) expect([text, read(text)]).toEqual([text, 150]);
    // What the form itself writes when it opens.
    for (const cents of [1, 90, 150, 24990, 1500000]) expect(read((cents / 100).toFixed(2))).toBe(cents);
    // The example shown to whoever was refused is itself accepted.
    expect(read(exemploDeValor(idioma))).toBe(1500000);
  });

  it.each(EVERY)("%s in %s: one sign and three digits are thousands or refused, never 15.00", (idioma, moeda) => {
    const comma = COMMA_LANGUAGES.includes(idioma) || COMMA_CURRENCIES.includes(moeda);
    const point = !COMMA_LANGUAGES.includes(idioma) || !COMMA_CURRENCIES.includes(moeda);
    expect(parseReaisToCents("15,000", moeda, idioma)).toBe(comma ? 1500000 : null);
    expect(parseReaisToCents("15.000", moeda, idioma)).toBe(point ? 1500000 : null);
  });

  it.each(EVERY)("%s in %s: what is malformed is refused, never guessed", (idioma, moeda) => {
    for (const text of ["", ".", ",", "abc", "15k", "-15", "15.00.0", "1.5000", "1,5000", "1500.000", "0.500", "0,500", "1.23.456", "1 5000", "1.234.5", "1,234.567"])
      expect([text, parseReaisToCents(text, moeda, idioma)]).toEqual([text, null]);
  });

  it("without a known writer, three digits are thousands with either sign", () => {
    expect(["15.000", "15,000", "15.000,50", "249.90", "15.00.0"].map(lerPrecoSolto)).toEqual([1500000, 1500000, 1500050, 24990, null]);
  });

  // The currency of every company that exists today: the same cents as before the change.
  it("what was recorded right in reais is recorded the same", () => {
    for (const idioma of [undefined, ...IDIOMAS]) {
      const read = (text: string) => parseReaisToCents(text, "BRL", idioma);
      expect(["15000", "15.000,00", "15,5", "15,50", "15.50", "0,99", ",99", "15,", "1.234,56", "1,234.56", "1.234.567,89"].map(read))
        .toEqual([1500000, 1500000, 1550, 1550, 1550, 99, 99, 1500, 123456, 123456, 123456789]);
      expect(read("15.000")).toBe(1500000);
    }
  });
});

describe("the dollar sign follows the reader", () => {
  const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");

  it("« $ » in English, « US$ » in every other language and when the reader is not known", () => {
    for (const idioma of [undefined, ...IDIOMAS]) {
      const sign = idioma === "en" ? "$" : "US$";
      expect(simboloDaMoeda("USD", idioma)).toBe(sign);
      expect(formatCents(1500050, "USD", idioma)).toBe(`${sign}15,000.50`);
      expect(formatValorDoNegocio(1500050, "USD", { idioma, semCentavos: true })).toBe(`${sign}15,001`);
    }
  });

  it("other readers keep the formatting of the currency, with a Dutch euro format", () => {
    for (const moeda of MOEDAS_SERVIDAS.filter((m) => m !== "USD")) {
      for (const idioma of IDIOMAS) {
        const esperado = moeda === "EUR" && idioma === "nl"
          ? "€ 15.000,50"
          : plain(formatCents(1500050, moeda));
        expect(plain(formatCents(1500050, moeda, idioma))).toBe(esperado);
      }
    }
  });
});

describe("formatCentsBRL", () => {
  it("mostra em reais o que está guardado em centavos", () => {
    expect(formatCentsBRL(24990).replace(/ /g, " ")).toBe("R$ 249,90");
    expect(formatCentsBRL(0).replace(/ /g, " ")).toBe("R$ 0,00");
  });
});

/** Os espaços que o `Intl` emite são NBSP (U+00A0) ou narrow NBSP (U+202F). */
const semNbsp = (s: string) => s.replace(/[\u00A0\u202F]/g, " ");

describe("formatCents", () => {
  /**
   * ⚠️ Quem escolhe o locale do FORMATO é a MOEDA, não o idioma de quem lê.
   *
   * Parecia natural reusar `tagDeIdioma()` — o mesmo `es` que a interface já
   * resolve. Medido, não deduzido:
   *
   *     Intl.NumberFormat("es",    {currency:"MXN"}) -> "249,90 MXN"
   *     Intl.NumberFormat("es-MX", {currency:"MXN"}) -> "$249.90"
   *
   * O `es` puro cai na convenção da ESPANHA: vírgula decimal e o código ISO
   * depois do número. Quem vende no México lê "$249.90". O idioma da interface
   * é preferência de quem LÊ; a moeda é fato do NEGÓCIO, e é ela que manda no
   * separador decimal e no símbolo.
   */
  it("formata cada moeda na convenção de quem a usa", () => {
    expect(semNbsp(formatCents(24990, "BRL"))).toBe("R$ 249,90");
    expect(semNbsp(formatCents(24990, "MXN"))).toBe("$249.90");
    expect(semNbsp(formatCents(24990, "USD"))).toBe("US$249.90");
    expect(semNbsp(formatCents(24990, "USD", "en"))).toBe("$249.90");
    // Kwanza: símbolo DEPOIS do número e vírgula decimal, que é a convenção de
    // Angola — `formatadorDa` maximiza `und-AO` para `pt-AO` e é o ICU que
    // decide, não uma tabela nossa.
    expect(semNbsp(formatCents(24990, "AOA"))).toBe("249,90 Kz");
    // Euro: moeda sem país. A maximização de `und-EU` daria `€249.90`, a
    // convenção irlandesa; Portugal, Espanha, França, Alemanha e Itália
    // escrevem assim.
    expect(semNbsp(formatCents(24990, "EUR"))).toBe("249,90 €");
    expect(semNbsp(formatCents(149700, "EUR"))).toBe("1497,00 €");
  });

  /**
   * Servir uma moeda são TRÊS coisas juntas (ver o bloco de `MOEDAS_SERVIDAS`):
   * o seletor oferece, o schema aceita e `formatCents` sabe escrevê-la. As duas
   * primeiras já têm guarda em `tests/unit/moeda-da-organizacao-se-escolhe-na-tela.test.ts`;
   * a terceira é esta. Sem ela, uma moeda podia entrar na lista e cair no ramo
   * de degradação (`"AOA 249.90"`) sem nada ficar vermelho.
   */
  it("toda moeda servida sai formatada, nenhuma cai no ramo de degradação", () => {
    for (const moeda of MOEDAS_SERVIDAS) {
      expect(semNbsp(formatCents(24990, moeda))).not.toBe(`${moeda} 249.90`);
    }
  });

  /**
   * ⚠️ `_cents` não é sempre "centésimos", e o CHECK do banco não impede isso.
   *
   * `catalog_products.moeda` aceita qualquer `^[A-Z]{3}$`, mas todo o código de
   * dinheiro divide por 100 em duro. JPY e CLP não têm subunidade: 25.000
   * unidades menores são ￥25.000, e o /100 fixo mostra ￥250 — cem vezes menos,
   * no número que o agente de IA cota ao cliente.
   *
   * A permissão do schema é mais larga que a aritmética do código. Derivar as
   * unidades menores do próprio `Intl` fecha a diferença sem tabela na mão.
   */
  it("respeita as unidades menores da moeda, que nem sempre são 2", () => {
    expect(semNbsp(formatCents(25000, "JPY"))).toBe("￥25,000");
    expect(semNbsp(formatCents(25000, "CLP"))).toBe("$25.000");
    expect(semNbsp(formatCents(25000, "BRL"))).toBe("R$ 250,00");
  });


  /**
   * ⚠️ `formatCents` é EXPORTADA e roda num client component
   * (`app/app/products/_client.tsx`) — um valor de moeda ruim não pode
   * derrubar o render da lista inteira de produtos. Medido antes de escrever
   * o guard: `new Intl.NumberFormat(locale, {style:"currency", currency})`
   * LANÇA para `""`, `"BR"` (2 letras), `undefined` e `null`, mesmo que o
   * CHECK do banco (`^[A-Z]{3}$`) garanta o formato em toda linha que passa
   * por ele — a função não pode presumir que todo chamador futuro respeita
   * essa garantia. As cinco cópias que esta função substitui tinham
   * `try/catch` (ex.: `CRMSidePanel.tsx:201`); esta precisa da mesma rede.
   */
  it("não lança para moeda ruim — mostra o número em vez de derrubar a tela", () => {
    expect(() => formatCents(24990, "")).not.toThrow();
    expect(() => formatCents(24990, "BR")).not.toThrow();
    expect(() => formatCents(24990, undefined as unknown as string)).not.toThrow();
    expect(() => formatCents(24990, null as unknown as string)).not.toThrow();

    // O fallback precisa continuar informativo — o número certo, não "—" nem "".
    expect(formatCents(24990, "")).toContain("249");
  });
});
describe("MOEDAS_SERVIDAS — a lista que a tela oferece", () => {
  /**
   * ⚠️ ESTE CASO EXISTE PORQUE O ITEM NÃO TINHA GATE NENHUM.
   * Acrescentar `AOA` à lista é aditivo e não quebra teste algum: medido
   * tirando a moeda de volta — `lib/money.test.ts` seguia 11/11 e o
   * `tsc` saía zerado. Ou seja, nada prendia a oferta na tela, e quem
   * instalou em Angola voltaria a não ter como escolher a própria moeda
   * sem ninguém ficar sabendo.
   *
   * O que este caso prende é a OFERTA, não o padrão: o padrão continua
   * sendo o real, e isso é o caso seguinte.
   */
  it("serve o kwanza, e continua servindo as três de antes", () => {
    expect(MOEDAS_SERVIDAS).toContain("AOA");
    expect(MOEDAS_SERVIDAS).toContain("BRL");
    expect(MOEDAS_SERVIDAS).toContain("MXN");
    expect(MOEDAS_SERVIDAS).toContain("USD");
  });

  it("serve o euro, com o símbolo que o seletor mostra", () => {
    expect(MOEDAS_SERVIDAS).toContain("EUR");
    expect(simboloDaMoeda("EUR")).toBe("€");
  });

  it("e o padrão de quem não escolheu segue sendo o real", () => {
    expect(MOEDA_PADRAO).toBe("BRL");
  });

  /**
   * O sol peruano (PEN), para quem opera no Peru (#6667). Servir é o conjunto
   * das três coisas do bloco de `MOEDAS_SERVIDAS`: o seletor oferece, o
   * schema aceita e `formatCents` escreve na convenção do Peru — `und-PE`
   * maximiza para `es-PE`, que escreve «S/ 1,234.50» (ponto decimal,
   * vírgula de milhar). Medido no ICU do Node 22.
   */
  it("serve o sol peruano, escrito como no Peru", () => {
    expect(MOEDAS_SERVIDAS).toContain("PEN");
    expect(semNbsp(formatCents(123450, "PEN"))).toBe("S/ 1,234.50");
    expect(semNbsp(formatCents(24990, "PEN"))).toBe("S/ 249.90");
    expect(simboloDaMoeda("PEN")).toBe("S/");
  });

  it("lê o valor digitado em soles com a régua do Peru", () => {
    expect(parseReaisToCents("1,234.50", "PEN")).toBe(123450);
    expect(parseReaisToCents("1,300", "PEN")).toBe(130000);
    expect(parseReaisToCents("249.90", "PEN")).toBe(24990);
    expect(parseReaisToCents("150", "PEN")).toBe(15000);
  });
});

describe("formatValorDoNegocio — a régua do negócio é ×100 em qualquer moeda", () => {
  const semNbsp = (t: string) => t.replace(/[\u00a0\u202f]/g, " ");

  it("⭐ guarani: 12.500.000 no negócio é ₲125.000, não cem vezes mais", () => {
    expect(semNbsp(formatValorDoNegocio(12_500_000, "PYG"))).toBe("Gs. 125.000");
    expect(semNbsp(formatValorDoNegocio(25_000_000, "PYG"))).toBe("Gs. 250.000");
  });

  it("em moeda de duas casas coincide com formatCents", () => {
    expect(semNbsp(formatValorDoNegocio(24990, "BRL"))).toBe(semNbsp(formatCents(24990, "BRL")));
  });

  it("sem centavos é o formato do card: real continua como sempre foi", () => {
    expect(semNbsp(formatValorDoNegocio(125_000, "BRL", { semCentavos: true }))).toBe("R$ 1.250");
    expect(semNbsp(formatValorDoNegocio(12_500_000, "PYG", { semCentavos: true }))).toBe("Gs. 125.000");
  });
});

describe("somaPorMoeda — cada moeda no seu balde (#1531)", () => {
  type Item = { cents: number | null; moeda: string };
  const somar = (itens: Item[]) =>
    somaPorMoeda(
      itens,
      (i) => i.cents,
      (i) => i.moeda,
    );

  it("soma dentro da moeda e nunca entre moedas", () => {
    const soma = somar([
      { cents: 100, moeda: "BRL" },
      { cents: 200, moeda: "EUR" },
      { cents: 300, moeda: "BRL" },
    ]);
    expect([...soma]).toEqual([
      ["BRL", 400],
      ["EUR", 200],
    ]);
  });

  it("sem valor não entra nem cria a moeda; zero cria", () => {
    const soma = somar([
      { cents: null, moeda: "USD" },
      { cents: 0, moeda: "BRL" },
    ]);
    expect(soma.has("USD")).toBe(false);
    expect(soma.get("BRL")).toBe(0);
  });
});

describe("formatSomaPorMoeda", () => {
  it("com uma moeda só é exatamente o formatador", () => {
    const soma = new Map([["BRL", 24990]]);
    expect(formatSomaPorMoeda(soma, formatValorDoNegocio)).toBe(formatValorDoNegocio(24990, "BRL"));
  });

  it("a régua é de quem chama: o mesmo guarani sai certo ou 100× conforme o formatador", () => {
    const soma = new Map([["PYG", 12_500_000]]);
    expect(semNbsp(formatSomaPorMoeda(soma, formatValorDoNegocio))).toBe("Gs. 125.000");
    expect(semNbsp(formatSomaPorMoeda(soma, formatCents))).toBe("Gs. 12.500.000");
  });

  it("ordem: `primeira` e depois as demais em ordem alfabética", () => {
    const soma = new Map([
      ["USD", 10000],
      ["EUR", 10000],
      ["BRL", 10000],
    ]);
    expect(semNbsp(formatSomaPorMoeda(soma, formatCents, { primeira: "USD" }))).toBe(
      "US$100.00 + R$ 100,00 + 100,00 €",
    );
    // `primeira` fora da soma é ignorada — não inventa uma parcela zerada.
    expect(semNbsp(formatSomaPorMoeda(soma, formatCents, { primeira: "MXN" }))).toBe(
      "R$ 100,00 + 100,00 € + US$100.00",
    );
  });

  it("⭐ símbolo repetido leva o código; símbolo único não", () => {
    const pesoEDolar = new Map([
      ["MXN", 150000],
      ["USD", 10000],
    ]);
    const emIngles = (cents: number, moeda: string) => formatCents(cents, moeda, "en");
    expect(semNbsp(formatSomaPorMoeda(pesoEDolar, emIngles, { idioma: "en" }))).toBe(
      "$1,500.00 MXN + $100.00 USD",
    );
    // Fora do inglês o dólar é « US$ », e os dois já se distinguem.
    expect(semNbsp(formatSomaPorMoeda(pesoEDolar, formatCents))).toBe("$1,500.00 + US$100.00");

    const realEEuro = new Map([
      ["BRL", 10000],
      ["EUR", 10000],
    ]);
    expect(semNbsp(formatSomaPorMoeda(realEEuro, formatCents))).toBe("R$ 100,00 + 100,00 €");
  });

  it("soma vazia é texto vazio", () => {
    expect(formatSomaPorMoeda(new Map(), formatCents)).toBe("");
  });
});
