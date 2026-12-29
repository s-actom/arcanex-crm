import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * O CANAL `stable` MOVE EM BLOCO, NUNCA POR IMAGEM.
 *
 * ## O que aconteceu
 *
 * Medido no registro público durante o corte da v1.12.0 (issue #488), com sonda
 * de DIGEST — a ingênua ("a tag `stable` existe?") devolve `200` nas três e não
 * prova nada, porque `stable` existe desde a 1.11.0:
 *
 *     arcanexcrm          1.12.0   404
 *     arcanexcrm          stable   sha256:0235d02b…   ← 1.11.0
 *     arcanexcrm-worker      stable   sha256:66c7bde4…   ← 1.12.0
 *     arcanexcrm-scheduler   stable   sha256:ac6b87cc…   ← 1.12.0
 *
 * Quem instalasse por `stable` naquela janela recebia **app 1.11.0 com worker e
 * scheduler 1.12.0**. Os três serviços saem do mesmo repositório e compartilham
 * código; rodar dois numa versão e o terceiro noutra é um estado que nenhum
 * teste cobre e que ninguém escolheu.
 *
 * A causa foi de FORMA, não de conteúdo: `type=raw,value=stable` vivia dentro do
 * job da matriz, então cada imagem movia o canal sozinha, sem saber se as irmãs
 * conseguiram. O job do app morreu em `Set up Buildx` — antes de compilar
 * qualquer coisa — enquanto worker e scheduler seguiram até o fim e moveram o
 * ponteiro.
 *
 * ## Por que `fail-fast: true` não seria o conserto
 *
 * É o conserto óbvio e ele chega tarde: quando o job do app falhou, as irmãs já
 * tinham publicado e já tinham movido `stable`. Abortá-las não desfaz o que já
 * foi publicado. O que separa os dois atos é publicar por NÚMERO sempre (cada
 * imagem, independente — ninguém instala por um número que o instalador não
 * escreveu) e mover o CANAL num job final, quando o conjunto está completo.
 *
 * ## O que este arquivo prova, e o que ele NÃO prova
 *
 * Ele mede a FORMA do YAML. A prova de comportamento só existe num push de tag
 * real — é o único evento que move `stable` —, e quem a faz é o passo "As três
 * imagens…" de `release.yml`, que agora compara DIGEST e falha alto quando o
 * canal não acompanhou a versão. Aqui se guarda a estrutura que torna aquele
 * passo verdadeiro; lá se guarda o efeito.
 */
const RAIZ = process.cwd();
const publish = readFileSync(join(RAIZ, ".github/workflows/publish-image.yml"), "utf8");
const release = readFileSync(join(RAIZ, ".github/workflows/release.yml"), "utf8");
const script = readFileSync(join(RAIZ, "scripts/release-images.sh"), "utf8");

/** The body of one function of the release script, without comments. */
function funcao(nome: string): string {
  const t = new RegExp(`^${nome}\\(\\) \\{[^\\n]*\\n([\\s\\S]*?)^\\}`, "m").exec(script)?.[1] ?? "";
  expect(t, `função \`${nome}\` sumiu de scripts/release-images.sh`).not.toBe("");
  return t.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
}

const lista = (nome: string): string[] =>
  (new RegExp(`^${nome}="([^"]*)"$`, "m").exec(script)?.[1] ?? "").split(/\s+/).filter(Boolean);

/**
 * O corpo de um job, do cabeçalho até o próximo job.
 *
 * Começa no bloco `jobs:` de propósito: `on:` tem `  push:` na mesma indentação
 * de um job, e um helper que varra o arquivo inteiro devolveria aquilo como se
 * fosse job.
 */
function job(yml: string, nome: string): string {
  const linhas = yml.split("\n");
  const iJobs = linhas.findIndex((l) => /^jobs:\s*$/.test(l));
  if (iJobs === -1) return "";
  const i = linhas.findIndex((l, n) => n > iJobs && l === `  ${nome}:`);
  if (i === -1) return "";
  const fim = linhas.findIndex((l, n) => n > i && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(l));
  return linhas.slice(i, fim === -1 ? undefined : fim).join("\n");
}

/** O mesmo corpo, sem os comentários. */
function corpo(yml: string, nome: string): string {
  const t = job(yml, nome);
  expect(t, `o job \`${nome}\` sumiu de publish-image.yml/release.yml`).not.toBe("");
  return t
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("#"))
    .join("\n");
}

/**
 * Fonte única para o teste: a matriz que realmente constrói/publica as imagens.
 * Não copie a lista aqui. Se a matriz ganhar uma imagem, todos os laços abaixo
 * precisam ganhar junto ou o gate fica vermelho no mesmo PR.
 */
function imagensDaMatriz(): string[] {
  const t = job(publish, "build-and-push");
  const bloco = /matrix:\s*\n\s+include:\s*\n([\s\S]*?)(?=\n {4}steps:)/.exec(t)?.[1] ?? "";
  return [...bloco.matchAll(/^\s*-\s+name:\s*([A-Za-z0-9._-]+)\s*$/gm)]
    .map((m) => m[1]!)
    .sort();
}

/** Todos os `for img in ...; do` de um corpo de job, como conjuntos ordenados. */
function imagensDosLacos(t: string): string[][] {
  return [...t.matchAll(/for\s+img\s+in\s+([^;]+);\s*do/g)].map((m) =>
    m[1]!
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .sort(),
  );
}

const IMAGENS = imagensDaMatriz();

describe("o canal `stable` move em bloco", () => {
  it("o instrumento está vivo: enxerga os jobs e deriva imagens da matriz", () => {
    // Controle positivo. Sem ele, um helper que parou de casar devolve ""/[] e
    // asserções de ausência poderiam passar por vacuidade — vigiando nada.
    expect(job(publish, "build-and-push")).not.toBe("");
    expect(job(publish, "imagens-ok")).not.toBe("");
    expect(job(publish, "build-and-push")).toContain("matrix:");
    expect(
      IMAGENS.length,
      "não consegui extrair nenhuma imagem da matriz build-and-push",
    ).toBeGreaterThan(0);
    expect(new Set(IMAGENS).size, "a matriz declara nome de imagem duplicado").toBe(IMAGENS.length);
  });

  it("nenhuma imagem move o canal sozinha dentro da matriz", () => {
    const linhas = corpo(publish, "build-and-push")
      .split("\n")
      .filter((l) => l.includes("value=stable"));
    expect(
      linhas,
      "`stable` de volta na matriz: cada imagem volta a mover o canal sem saber das irmãs",
    ).toEqual([]);
  });

  it("o job de promoção espera o build, o boot do app E as imagens de fundo — nem uma a menos", () => {
    const needs = /needs:\s*\[([^\]]*)\]/.exec(corpo(publish, "promover-stable"))?.[1];
    expect(needs, "o job de promoção não declara `needs`").toBeDefined();
    // Conjunto exato, não `toContain`: exigir a presença de um deixaria remover
    // o outro, e é a remoção que reabre o buraco.
    expect(needs?.split(",").map((s) => s.trim()).sort()).toEqual([
      "build-and-push",
      "imagem-do-app-sobe",
      // As imagens de fundo entram na #604: `arcanexcrm-worker` e
      // `arcanexcrm-scheduler` construíam e publicavam sem que nenhum job as
      // executasse — e o canal `stable` andava sobre um laço morto.
      "imagens-de-fundo-sobem",
      // #1938: `stable` copia o índice multi-arquitetura, que só existe depois
      // que as duas pernas de cada imagem foram unidas.
      "juntar-manifestos",
      // The fifth image joins the block: its digest only exists after it booted.
      "wacalls-por-digest",
    ]);
  });

  it("a promoção NÃO roda com `always()` — isso a faria promover por cima de uma irmã que falhou", () => {
    expect(corpo(publish, "promover-stable")).not.toMatch(/always\(\)/);
  });

  it("a promoção cobre as imagens da matriz mais o WaCalls, ao conferir e ao mover", () => {
    expect(corpo(publish, "promover-stable")).toContain('release-images.sh promote "$VERSION"');
    expect(lista("CRM_IMAGES").sort()).toEqual(IMAGENS);
    expect(script).toContain('ALL_IMAGES="$CRM_IMAGES arcanexcrm-wacalls"');
    // One list, built while checking the five, is the only thing the move loop walks.
    const promover = funcao("cmd_promote");
    expect(promover).toContain("for image in $ALL_IMAGES; do");
    expect(promover).toContain('wanted="$wanted $image@$want"');
    expect(promover).toMatch(/for ref in \$wanted; do[\s\S]*imagetools create/);
  });

  it("toda conferência de plataforma vem ANTES do primeiro ponteiro movido", () => {
    // Conferir dentro do laço que move faz uma falha na 3ª imagem deixar a 1ª e
    // a 2ª já em `stable` — o canal dividido da #488, agora por erro de rede.
    const t = funcao("cmd_promote");
    const primeiroMove = t.indexOf("imagetools create");
    const ultimaConferencia = t.lastIndexOf("manifesto_tem_plataforma");
    expect(primeiroMove, "a promoção não move o canal").toBeGreaterThan(-1);
    expect(ultimaConferencia, "a promoção não confere plataforma nenhuma").toBeGreaterThan(-1);
    expect(t).toContain("linux/amd64");
    expect(t).toContain("linux/arm64");
    expect(
      ultimaConferencia,
      "há `manifesto_tem_plataforma` depois do primeiro `imagetools create`: o canal pode mover pela metade",
    ).toBeLessThan(primeiroMove);
  });

  it("a promoção REAPONTA o manifesto publicado, nunca reconstrói", () => {
    // Reconstruir o mesmo commit dá um digest DIFERENTE — foi o que aconteceu na
    // v1.3.0 e fez `stable` e `1.3.0` divergirem com o mesmo `revision`.
    // `imagetools create` copia o índice que já existe.
    expect(funcao("cmd_promote")).toMatch(/imagetools create/);
    expect(script).not.toMatch(/docker (buildx )?build /);
    expect(corpo(publish, "promover-stable")).not.toContain("build-push-action");
  });

  it("o canal só se move num push de tag `vX.Y.Z`", () => {
    const cond = / {4}if:\s*(.+)/.exec(corpo(publish, "promover-stable"))?.[1] ?? "";
    // As três condições, e cada uma barra um caminho medido: sem `push`, um
    // dispatch numa release ANTIGA faria `stable` REGREDIR; sem `tag`, um
    // dispatch numa branch moveria o canal; sem o `v`, uma tag de teste o move
    // (o registro já tem uma `quebrada-teste`).
    expect(cond).toContain("github.event_name == 'push'");
    expect(cond).toContain("github.ref_type == 'tag'");
    expect(cond).toContain("startsWith(github.ref_name, 'v')");
  });

  it("a promoção declara o privilégio que ela usa, no menor escopo", () => {
    expect(corpo(publish, "promover-stable")).toMatch(/^ {6}packages: write$/m);
  });
});

describe("o corte da release confere o CANAL, não só a existência da versão", () => {
  it("a espera da release cobre as imagens da matriz, e o canal é conferido pelo script", () => {
    const lacos = imagensDosLacos(corpo(release, "cortar-tag"));
    expect(lacos, "cortar-tag deve ter um `for img in ...`: a publicação da versão").toHaveLength(1);
    expect(lacos[0]).toEqual(IMAGENS);
    expect(corpo(release, "cortar-tag")).toContain('release-images.sh check-stable "v${VERSAO}"');
  });

  it("a espera cobre o nome do WaCalls, que sai no fim da publicação", () => {
    const t = corpo(release, "cortar-tag");
    expect(t).toContain("for _ in $(seq 1 80); do");
    // No job limit means the 360-minute default; a limit added later must hold the 40-minute wait.
    expect(t).not.toMatch(/^ {4}timeout-minutes:/m);
  });

  it("compara DIGEST — `stable` e a versão têm de ser o mesmo manifesto", () => {
    expect(script, "a conferência não lê digest: `200` na tag `stable` é satisfeito desde a 1.11.0").toContain(
      "{{.Manifest.Digest}}",
    );
    expect(funcao("cmd_check_stable")).toContain("stable");
    expect(funcao("cmd_check_stable")).toContain("::error::");
  });
});

describe("WaCalls: a versão só ganha nome depois de arrancar nas duas arquiteturas", () => {
  it("não há segundo workflow nem botão manual que publique", () => {
    expect(existsSync(join(RAIZ, ".github/workflows/publish-wacalls.yml"))).toBe(false);
    expect(publish).not.toMatch(/^\s*workflow_dispatch:/m);
  });

  it("envia só por digest, numa etiqueta, nas duas arquiteturas, com limite de tempo", () => {
    const t = corpo(publish, "wacalls-por-digest");
    expect(t).toContain(
      "if: github.event_name == 'push' && github.ref_type == 'tag' && startsWith(github.ref_name, 'v')",
    );
    expect(t).toContain("needs: [a-tag-veio-da-main]");
    expect(t).toContain("push-by-digest=true");
    expect(t).not.toMatch(/^\s+tags:/m);
    expect(t).toMatch(/arch: amd64[\s\S]*arch: arm64/);
    expect(t).toMatch(/^ {4}timeout-minutes: 15$/m);
    expect(corpo(publish, "promover-stable")).toMatch(/^ {4}timeout-minutes: 10$/m);
  });

  it("licenças e arranque vêm ANTES de o digest sair do job", () => {
    const t = corpo(publish, "wacalls-por-digest");
    const licencas = t.indexOf('check-image-notices.sh "$IMAGE" wacalls');
    const arranque = t.indexOf('sonda-wacalls-na-imagem.sh "$IMAGE"');
    const saida = t.indexOf('echo "digest-${ARCH}=');
    expect(licencas).toBeGreaterThan(-1);
    expect(arranque).toBeGreaterThan(licencas);
    expect(saida).toBeGreaterThan(arranque);
  });

  it("o nome é dado na promoção, antes de mover `stable`, com os digests testados por env", () => {
    const t = corpo(publish, "promover-stable");
    expect(t).toContain("DIGEST_AMD64: ${{ needs.wacalls-por-digest.outputs.digest-amd64 }}");
    expect(t).toContain("DIGEST_ARM64: ${{ needs.wacalls-por-digest.outputs.digest-arm64 }}");
    const nome = t.indexOf('release-images.sh name-wacalls "$VERSION" "$DIGEST_AMD64" "$DIGEST_ARM64"');
    expect(nome).toBeGreaterThan(-1);
    expect(t.indexOf("release-images.sh promote")).toBeGreaterThan(nome);
  });

  it("uma versão já publicada não é reconstruída nem reapontada", () => {
    // The `if` must be on the build step itself: elsewhere in the job it guards nothing.
    const build = corpo(publish, "build-and-push")
      .split(/^ {6}- /m)
      .find((passo) => /^ {8}id: build$/m.test(passo));
    expect(build, "o passo `id: build` sumiu").toBeDefined();
    expect(build).toMatch(/^ {8}if: steps\.published\.outputs\.exists != 'yes'$/m);
    expect(corpo(publish, "juntar-manifestos")).toContain(
      '[ "$exists" = no ] || { echo "${tag}: version already published, left as it is"; continue; }',
    );
    for (const nome of ["build-and-push", "wacalls-por-digest"]) {
      expect(corpo(publish, nome)).toContain("release-images.sh published");
      expect(corpo(publish, nome)).toContain("steps.published.outputs.exists != 'yes'");
    }
    const juntar = corpo(publish, "juntar-manifestos");
    expect(juntar.indexOf("release-images.sh published")).toBeGreaterThan(-1);
    expect(juntar.indexOf("release-images.sh published")).toBeLessThan(juntar.indexOf("imagetools create"));
    // X.Y sorts before X.Y.Z, so a half-done run is redone instead of skipped.
    expect(juntar).toContain("LC_ALL=C sort");
  });
});

describe("verify-published-images: both checks read the same registry", () => {
  it("the stable check gets the namespace of selfhost-kit/_common.sh, whoever owns the repository", () => {
    const verify = readFileSync(join(RAIZ, ".github/workflows/verify-published-images.yml"), "utf8");
    const run = /- name: The five stable tags are one release\n {8}run: (.+)$/m.exec(verify)?.[1];
    expect(run, "the step is gone or no longer a one-line `run`").toBeDefined();
    const kit = readFileSync(join(RAIZ, "selfhost-kit/_common.sh"), "utf8");
    const namespace = /^IMG_NS="([^"$]+)"$/m.exec(kit)?.[1];
    expect(namespace).toBeDefined();

    // The step itself runs, with the real _common.sh and a stand-in for the script
    // that fails: the step must fail with it.
    const dir = mkdtempSync(join(tmpdir(), "verify-ns-"));
    try {
      mkdirSync(join(dir, "scripts"));
      cpSync(join(RAIZ, "selfhost-kit"), join(dir, "selfhost-kit"), { recursive: true });
      writeFileSync(join(dir, "scripts/release-images.sh"), 'echo "read=${IMG_NS:-unset} $*"\nexit 3\n');
      const out = spawnSync("bash", ["-e", "-c", run!], {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: dir, GITHUB_REPOSITORY_OWNER: "another-owner" } as unknown as NodeJS.ProcessEnv,
      });
      expect(out.stdout, out.stderr).toContain(`read=${namespace} check-stable`);
      expect(out.status).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
