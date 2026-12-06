/**
 * Next.js build output carries Server Actions and Preview Mode keys. A public
 * image therefore leaks those build artifacts. They are not authentication
 * secrets by themselves, but they become dangerous if the app starts using
 * bound Server Actions or Preview/Draft Mode. This guard makes that dependency
 * explicit: the source must stay free of those features, and the installer must
 * generate an installation-specific runtime Server Actions key.
 *
 * See docs/security/nextjs-build-keys.md and scripts/security/next-image-gate.sh.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const raiz = process.cwd();
const ler = (p: string) => readFileSync(join(raiz, p), "utf8");

function arquivos(dir: string, acc: string[] = []): string[] {
  for (const entrada of readdirSync(join(raiz, dir))) {
    const rel = join(dir, entrada);
    const st = statSync(join(raiz, rel));
    if (st.isDirectory()) arquivos(rel, acc);
    else if (/\.(ts|tsx)$/.test(entrada) && !/\.(test|spec)\.(ts|tsx)$/.test(entrada)) acc.push(rel);
  }
  return acc;
}

const FONTES = ["app", "components", "lib"].flatMap((d) => arquivos(d));
const CONTEUDO = FONTES.map((f) => ({ f, s: ler(f) }));

describe("chaves de build do Next não são barreiras de autenticação", () => {
  it("o app não usa Preview/Draft Mode (as chaves de preview não têm consumidor)", () => {
    const padroes = /\b(draftMode|setPreviewData)\s*\(|__prerender_bypass|previewModeId/;
    expect(CONTEUDO.filter(({ s }) => padroes.test(s)).map(({ f }) => f)).toEqual([]);
  });

  it("o app não usa Server Actions com argumentos vinculados (closures)", () => {
    const padroes = /action=\{[^}]*\.bind|formAction=\{[^}]*\.bind|\.bind\(\s*null\s*,/;
    expect(CONTEUDO.filter(({ s }) => padroes.test(s)).map(({ f }) => f)).toEqual([]);
  });

  it("o instalador gera uma chave de Server Actions por instalação", () => {
    const install = ler("selfhost-kit/install.sh");
    const update = ler("selfhost-kit/update.sh");
    const common = ler("selfhost-kit/_common.sh");
    expect(common).toContain("ensure_next_actions_key()");
    expect(common).toContain("NEXT_SERVER_ACTIONS_ENCRYPTION_KEY");
    expect(common).toContain("openssl rand -base64 32");
    expect(install).toContain("NEXT_SERVER_ACTIONS_ENCRYPTION_KEY");
    expect(update).toContain("ensure_next_actions_key .env");
    expect(ler(".env.selfhost.example")).toContain("NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=");
  });

  it("o compose entrega o .env inteiro ao app", () => {
    expect(ler("docker-compose.prod.yml")).toMatch(/app:[\s\S]*?env_file:\s*\n?\s*-?\s*\.env/);
  });

  it("existe um gate de imagem que falha se uma chave chegar ao browser", () => {
    const gate = ler("scripts/security/next-image-gate.sh");
    expect(gate).toContain(".next/static");
    expect(gate).toContain("NEXT_SERVER_ACTIONS_ENCRYPTION_KEY");
    expect(gate).toContain("draftMode");
  });
});
