/**
 * 9847 — EVERY KIND THE CODE WRITES IN `ref_kind` / `entity_kind` IS CLASSIFIED. An unclassified kind is hidden from a
 * restricted seller, so a new notice would silently disappear for them: say where it points.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const PADROES = [
  /(?:ref_kind|refKind|entity_kind|entityKind|p_entity_kind)\s*(?::|=|=>)\s*["'`]([a-z_]+)["'`]/g,
  /const\s+(?:\w+_)?REF(?:_\w+)?\s*(?::[^=\n]+)?=\s*["']([a-z_]+)["']/g,
  /emit_event\(\s*'[a-z0-9_.]+'\s*,\s*'([a-z_]+)'/g,
  // The registry of notice targets.
  /^ {2}([a-z_]+): ?\{ ?tabela:/gm,
];

function fontes(pasta: string): string[] {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((e) => {
    const caminho = join(pasta, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : fontes(caminho);
    return /\.tsx?$/.test(e.name) && !/\.test[.-]/.test(e.name) ? [caminho] : [];
  });
}

describe("todo tipo de referência tem regra", () => {
  it("o que o código grava está classificado", () => {
    const escritos = new Map<string, string>();
    for (const arquivo of [...["app", "lib", "workers"].flatMap(fontes), "supabase/baseline.sql"]) {
      const texto = readFileSync(arquivo, "utf8");
      for (const padrao of PADROES) for (const achado of texto.matchAll(padrao)) escritos.set(achado[1]!, arquivo);
    }
    // Positive control: a scan that stopped matching would pass with nothing.
    expect(escritos.size).toBeGreaterThan(30);
    const com = new Set(sql("select tipo from private.fn_tipos_de_referencia();").split("\n").map((l) => l.trim()));
    expect([...escritos].filter(([tipo]) => !com.has(tipo))).toEqual([]);
  });

  // Moving a kind here opens it to every restricted seller, so the list is exact.
  it("os tipos que nunca apontam para um cliente são estes", () => {
    expect(sql("select string_agg(tipo, ' ' order by tipo) from private.fn_tipos_de_referencia() where alvo is null;").trim()).toBe(
      [
        "ai_agent", "ai_budget", "ai_knowledge_source", "ai_provider_credential", "cache_hit_ratio",
        "catalog_feed_price", "catalog_feed_source", "channel_session", "external", "followup_flow",
        "hotelaria_propriedade", "incident", "janela_de_envio_fechada", "loja_integrada_webhook", "number_health",
        "numero_mudo", "nuvemshop_integration", "nuvemshop_webhook", "organization", "plano", "user", "yampi_webhook",
      ].join(" "),
    );
  });
});
