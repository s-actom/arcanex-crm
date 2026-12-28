/**
 * Telemetry is operator-owned and opt-in.
 *
 * Arcanex CRM ships no project DSN, no community token and no default sender.
 * The legacy `comunidade` token inherited from upstream must not re-enable a
 * maintainer-controlled endpoint.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  DEFAULT_SENTRY_DSN,
  INTEGRACAO_DE_SESSAO,
  INTEGRACAO_DE_TRACING,
  integracoesDoCliente,
  isCommunityDsn,
  resolveSentryDsn,
} from "@/lib/sentry/dsn";

const PADRAO = [
  { name: "InboundFilters" },
  { name: "Breadcrumbs" },
  { name: INTEGRACAO_DE_SESSAO },
  { name: INTEGRACAO_DE_TRACING },
  { name: "GlobalHandlers" },
] as const;

const PROPRIO = "https://abc123@o0.ingest.sentry.io/42";

describe("operator-owned telemetry", () => {
  it("tem nenhum DSN padrão", () => {
    expect(DEFAULT_SENTRY_DSN).toBe("");
  });

  it("desliga com vazio, espaços, off/false/0 e rejeita o token legado", () => {
    for (const valor of ["", "   ", "off", "OFF", "false", "0", "comunidade", "Comunidade"]) {
      expect(resolveSentryDsn(valor), valor).toBeUndefined();
    }
  });

  it("aceita e normaliza o DSN do operador", () => {
    expect(resolveSentryDsn(`  ${PROPRIO}  `)).toBe(PROPRIO);
    expect(resolveSentryDsn(PROPRIO)).toBe(PROPRIO);
  });

  it("não classifica nenhum DSN como comunidade", () => {
    expect(isCommunityDsn(undefined)).toBe(false);
    expect(isCommunityDsn(PROPRIO)).toBe(false);
  });

  it("mantém todas as integrações do SDK para o Sentry do operador", () => {
    expect(integracoesDoCliente(PADRAO, false).map((i) => i.name)).toEqual(
      PADRAO.map((i) => i.name),
    );
    // O parâmetro legado não remove mais nada: não existe DSN de comunidade.
    expect(integracoesDoCliente(PADRAO, true).map((i) => i.name)).toEqual(
      PADRAO.map((i) => i.name),
    );
  });

  it("não muta a lista de defaults do SDK", () => {
    const entrada = [...PADRAO];
    integracoesDoCliente(entrada, true);
    expect(entrada).toHaveLength(PADRAO.length);
  });
});

describe("call sites", () => {
  const raiz = process.cwd();

  it("o cliente passa as integrações como função e não depende do token de comunidade", () => {
    const fonte = readFileSync(path.join(raiz, "instrumentation-client.ts"), "utf8");
    expect(fonte).toMatch(/integrations:\s*\(/);
    expect(fonte).toContain("integracoesDoCliente(padraoDoSdk, false)");
    expect(fonte).not.toContain("isCommunityDsn");
    expect(fonte).not.toContain("DEFAULT_SENTRY_DSN");
  });

  it("servidor e edge não têm DSN fixo nem caminho de comunidade", () => {
    for (const arquivo of ["sentry.server.config.ts", "sentry.edge.config.ts"]) {
      const fonte = readFileSync(path.join(raiz, arquivo), "utf8");
      expect(fonte, arquivo).not.toContain("DEFAULT_SENTRY_DSN");
      expect(fonte, arquivo).not.toContain("isCommunityDsn");
      expect(fonte, arquivo).not.toMatch(/https:\/\/[a-f0-9]{32}@o\d+\.ingest/);
    }
  });

  it("o ambiente da suíte desliga a telemetria", () => {
    const gerador = readFileSync(path.join(raiz, "scripts/gerar-env-e2e.sh"), "utf8");
    expect(gerador).toMatch(/^SENTRY_DSN=off$/m);
  });
});
