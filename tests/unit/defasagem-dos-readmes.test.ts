import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  codigoDeSaida,
  compararReadmes,
  formatarRelatorio,
  type Relatorio,
} from "@/scripts/defasagem-dos-readmes.leitura";

/**
 * O RELATÓRIO DE DEFASAGEM ENTRE O README EM PORTUGUÊS E A TRADUÇÃO.
 *
 * ## O buraco que este teste guarda
 *
 * O selo de tradução (`scripts/selar-traducao.selo.ts`) declara, com razão
 * medida, que os READMEs ficam FORA dele: são o arquivo mais editado do
 * repositório, e selá-los transformaria cada conserto num PR bloqueado até duas
 * re-traduções. O desfecho realista não seria "traduções em dia" — seria alguém
 * rodar `--todas` sem traduzir, que é o único jeito de o selo morrer.
 *
 * A decisão está certa e deixa um buraco: sem selo e sem nada no lugar, a
 * tradução atrasada só aparece quando alguém repara. Este relatório é o que
 * ocupa o lugar — ele MEDE e AVISA, e não impede merge.
 *
 * ## Por que a régua compara forma, e não texto
 *
 * Título de seção é traduzido (`## Atualizar` × `## Updating`): comparar texto
 * daria 100% de divergência em par em dia. O que sobrevive à tradução é a
 * FORMA — quantas seções de cada nível, em que ordem — e o que os blocos de
 * código FAZEM, não o que os comentários dizem. Medido nos READMEs de hoje: uma
 * comparação linha a linha das cercas acusa 13 falsos positivos (`SEU_IP` ×
 * `YOUR_IP`, comentário traduzido na mesma linha do comando); a contagem de
 * blocos por seção acusa exatamente 1, que é dívida real.
 */

const RAIZ = path.resolve(__dirname, "../..");
const FIXTURES = path.join(RAIZ, "tests", "fixtures", "readmes");

function ler(nome: string): string {
  return readFileSync(path.join(RAIZ, nome), "utf8");
}

function par(original: string, traducao: string): Relatorio {
  return compararReadmes(
    { nome: original, conteudo: ler(original) },
    { nome: traducao, conteudo: ler(traducao) },
  );
}

function fixture(nome: string): string {
  return readFileSync(path.join(FIXTURES, nome), "utf8");
}

describe("defasagem dos READMEs — acha o que falta", () => {
  const pt = { nome: "pt.md", conteudo: fixture("pt.md") };
  const en = { nome: "en.md", conteudo: fixture("en.md") };

  it("aponta a SEÇÃO que só existe no original", () => {
    const r = compararReadmes(pt, en);
    const secoes = r.achados.filter((a) => a.tipo === "secao");

    expect(secoes).toHaveLength(1);
    expect(secoes[0]?.lado).toBe("traducao");
    expect(secoes[0]?.quantidade).toBe(1);
    // A contagem é o que se pode AFIRMAR. Nomear a seção pela posição foi
    // medido e erra (no par pt→es apontava "Agradecimentos" quando a que falta
    // é "Estrutura"), e apontar a seção errada ensina a ignorar o relatório.
    expect(secoes[0]?.detalhe).toContain("nível 3: 1 no original, 0 na tradução");
  });

  it("aponta o BLOCO de código que só existe no original", () => {
    const r = compararReadmes(pt, en);
    const blocos = r.achados.filter((a) => a.tipo === "bloco");

    expect(blocos).toHaveLength(1);
    expect(blocos[0]?.lado).toBe("traducao");
    expect(blocos[0]?.quantidade).toBe(1);
    // O comando é o que identifica o bloco: comentário é traduzido, comando não.
    expect(blocos[0]?.detalhe).toContain("SYSTEM_UPDATE_WINDOW");
  });

  it("na direção inversa, o lado do achado inverte junto", () => {
    const r = compararReadmes(en, pt);

    expect(r.achados.length).toBeGreaterThan(0);
    expect(r.achados.every((a) => a.lado === "original")).toBe(true);
  });

  it("par em dia não produz achado nenhum", () => {
    const r = compararReadmes(pt, pt);

    expect(r.achados).toEqual([]);
    expect(r.emDia).toBe(true);
  });

  it("estrutura divergente suspende o bloco em vez de apontar a seção errada", () => {
    // Caso medido no par pt→es: um H2 a menos faz todo ordinal seguinte
    // escorregar, e a comparação por posição acusa bloco de "Testes" dentro de
    // "Documentación". Aqui o `## Updating` sumiu inteiro — o relatório tem de
    // dizer que a estrutura divergiu e NÃO inventar achado de bloco.
    const original = {
      nome: "orig.md",
      conteudo:
        "# T\n\n## A\n\n```bash\num\n```\n\n## B\n\n```bash\ndois\n```\n\n## C\n\n```bash\ntres\n```\n",
    };
    const traducao = {
      nome: "trad.md",
      conteudo: "# T\n\n## A\n\n```bash\num\n```\n\n## C\n\n```bash\ntres\n```\n",
    };

    const r = compararReadmes(original, traducao);

    expect(r.blocosComparados).toBe(false);
    expect(r.achados.filter((a) => a.tipo === "bloco")).toEqual([]);
    expect(r.achados.filter((a) => a.tipo === "secao")).toHaveLength(1);
    expect(formatarRelatorio(r)).toContain("NÃO comparados");
  });

  it("o relatório é legível em pt-BR e nomeia as duas seções", () => {
    const texto = formatarRelatorio(compararReadmes(pt, en));

    expect(texto).toContain("Atualizar");
    expect(texto).toContain("Updating");
    expect(texto).toContain("SYSTEM_UPDATE_WINDOW");
  });
});

// This edition ships a single README (in English), so the cases that compared the
// real Portuguese/English pair are gone; the synthetic fixtures above cover the library.
describe("defasagem dos READMEs — os READMEs de verdade", () => {
  it("aplicado a si mesmo, o README não acusa defasagem", () => {
    const r = par("README.md", "README.md");

    expect(r.achados).toEqual([]);
    expect(r.emDia).toBe(true);
  });
});

describe("defasagem dos READMEs — o relatório nunca bloqueia por padrão", () => {
  const comDivida = compararReadmes(
    { nome: "pt.md", conteudo: fixture("pt.md") },
    { nome: "en.md", conteudo: fixture("en.md") },
  );

  it("com defasagem presente, o código de saída é 0", () => {
    expect(comDivida.emDia).toBe(false);
    expect(codigoDeSaida(comDivida, false)).toBe(0);
  });

  it("`--falhar` é opt-in: só então a defasagem vira código 1", () => {
    expect(codigoDeSaida(comDivida, true)).toBe(1);
  });

  it("par em dia sai 0 mesmo com `--falhar`", () => {
    const emDia = compararReadmes(
      { nome: "pt.md", conteudo: fixture("pt.md") },
      { nome: "pt.md", conteudo: fixture("pt.md") },
    );
    expect(codigoDeSaida(emDia, true)).toBe(0);
  });
});

describe("README drift CLI", () => {
  const pair = [
    "--original",
    "tests/fixtures/readmes/pt.md",
    "--traducao",
    "tests/fixtures/readmes/en.md",
  ];

  function run(...args: string[]) {
    return spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/defasagem-dos-readmes.ts", ...args],
      { cwd: RAIZ, encoding: "utf8" },
    );
  }

  it("reports drift without failing when pnpm forwards the leading separator", () => {
    const result = run("--", ...pair);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("SYSTEM_UPDATE_WINDOW");
    expect(result.stderr).toContain("código de saída 0");
  });

  it.each([
    { mode: "with", prefix: ["--"] },
    { mode: "without", prefix: [] },
  ])("reports the --falhar exit code $mode the separator", ({ prefix }) => {
    const result = run(...prefix, ...pair, "--falhar");
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("código de saída 1");
    expect(result.stderr).not.toContain("código de saída 0");
  });

  it("still rejects unknown options after the separator", () => {
    const result = run("--", "--unknown");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("argumento desconhecido: --unknown");
  });
});
