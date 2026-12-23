import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = process.cwd();
const template = readFileSync(join(RAIZ, ".env.selfhost.example"), "utf8");
const install = readFileSync(join(RAIZ, "selfhost-kit/install.sh"), "utf8");
const update = readFileSync(join(RAIZ, "selfhost-kit/update.sh"), "utf8");
const local = readFileSync(join(RAIZ, "ubuntu-local-installer.sh"), "utf8");
const i18n = readFileSync(join(RAIZ, "selfhost-kit/_i18n.sh"), "utf8");

function linhasAtivasDaChave(texto: string, chave: string): string[] {
  return texto
    .split("\n")
    .map((linha) => linha.trim())
    .filter((linha) => linha.startsWith(`${chave}=`));
}

describe("consentimento de telemetria no primeiro install", () => {
  it("o template não decide SENTRY_DSN pela pessoa", () => {
    expect(
      linhasAtivasDaChave(template, "SENTRY_DSN"),
      "SENTRY_DSN ativo no template faz load_env marcar a variável como definida e pula a pergunta de consentimento",
    ).toEqual([]);
    expect(template).toContain("# SENTRY_DSN=");
  });

  it.each([
    ["VPS", install],
    ["Ubuntu", local],
  ])("%s says what the operator's own Sentry receives before asking for its DSN", (_, script) => {
    const start = script.indexOf("Telemetria de erros (opcional)");
    const question = script.indexOf("DSN do seu Sentry (Enter deixa desligado)", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(question).toBeGreaterThan(start);
    const prompt = script.slice(start, question);
    expect(prompt).toContain("medições de");
    expect(prompt).toContain("Não há gravação contínua da sessão");
    expect(prompt).toContain("gravação dos instantes anteriores");
    expect(prompt).toContain("mascarados");
  });

  it("o instalador nunca grava o token da comunidade, que o app recusa, nem a chave vazia", () => {
    expect(install).toContain('if [ -z "${SENTRY_DSN+x}" ]; then');
    expect(install).toContain('SENTRY_DSN="off"');
    expect(install).not.toContain('SENTRY_DSN="comunidade"');
    expect(install).not.toContain('SENTRY_DSN=""');
    expect(install).toContain('envq SENTRY_DSN "${SENTRY_DSN:-}"');
  });

  it("a documentação do template explica as escolhas persistentes", () => {
    expect(template).toContain("O install.sh pergunta na primeira instalação");
    expect(template).toContain("SENTRY_DSN=off");
    expect(template).not.toContain("aceita o Sentry do projeto");
    expect(template).toContain("SENTRY_DSN=<seu-dsn>");
  });
});

describe("nothing converts an empty SENTRY_DSN into a token the app rejects", () => {
  it("the kit no longer carries the conversion", () => {
    const common = readFileSync(join(RAIZ, "selfhost-kit/_common.sh"), "utf8");
    for (const script of [install, update, common]) {
      expect(script).not.toContain("consentimento_de_telemetria");
    }
  });

  // Every place an operator or an assistant reads installation instructions from.
  it.each([
    ".env.selfhost.example",
    ".agents/skills/arcanex-instalar/SKILL.md",
    ".claude/skills/arcanex-instalar/SKILL.md",
    ".agents/skills/arcanex-instalar/references/o-que-a-instalacao-pede.md",
    ".claude/skills/arcanex-instalar/references/o-que-a-instalacao-pede.md",
    "ubuntu-local-installer.sh",
    "selfhost-kit/install.sh",
    "scripts/gerar-env-e2e.sh",
    "workers/agent-worker/main.ts",
    ".github/workflows/e2e.yml",
  ])("%s does not send anyone to the community Sentry", (file) => {
    expect(readFileSync(join(RAIZ, file), "utf8")).not.toMatch(
      /SENTRY_DSN=comunidade|Sentry da comunidade|DSN da comunidade|Sentry do projeto/,
    );
  });

  it("the .claude and .agents copies of the installation skill are the same text", () => {
    for (const file of ["SKILL.md", "references/o-que-a-instalacao-pede.md"]) {
      expect(readFileSync(join(RAIZ, ".claude/skills/arcanex-instalar", file), "utf8")).toBe(
        readFileSync(join(RAIZ, ".agents/skills/arcanex-instalar", file), "utf8"),
      );
    }
  });
});

describe("the translations never teach the rejected token", () => {
  it("no message tells the operator to write SENTRY_DSN=comunidade, which lib/sentry/dsn.ts rejects", () => {
    // O token é lido por lib/sentry/dsn.ts: traduzido, ele vira um DSN inválido
    // e quem seguir a mensagem fica sem telemetria achando que aceitou.
    const entradas = [...i18n.matchAll(/^\s*\["(.*)"\]="(.*)"\s*$/gm)].filter(([, pt]) =>
      (pt ?? "").includes("SENTRY_DSN=comunidade"),
    );
    expect(entradas).toEqual([]);
  });
});

describe("o instalador da VM local pergunta, em vez de gravar vazio", () => {
  it("faz a pergunta e grava a resposta", () => {
    expect(local).toContain("DSN do seu Sentry (Enter deixa desligado)");
    expect(local).toContain("SENTRY_DSN=$SENTRY_ESCOLHIDO");
    // O defeito que a #4936 mede: a chave gravada VAZIA no .env.local, que
    // parecia consentimento e (com o padrão novo) desliga a telemetria.
    expect(
      linhasAtivasDaChave(local, "SENTRY_DSN").filter(
        (linha) => linha.replace(/\s/g, "") === "SENTRY_DSN=",
      ),
    ).toEqual([]);
  });

  it("sem terminal não consente por ninguém: desliga dito por extenso", () => {
    expect(local).toContain('SENTRY_ESCOLHIDO="off"');
    expect(local).not.toContain('SENTRY_ESCOLHIDO="comunidade"');
  });
});
