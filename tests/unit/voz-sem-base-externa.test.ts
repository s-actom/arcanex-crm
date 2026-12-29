/**
 * The voice agent declares its own tools and offers none of the external database.
 * A change that brings them to a call has to decide the customer's identity first.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PASTA = join(process.cwd(), "workers/voice-agent");
const BASE_EXTERNA =
  /external[-_]db|external_data|crm_consultar_receita|dados-externos|receitas-externas|@\/lib\/ai\/runtime|@\/lib\/mcp\/(tools|server)["']/;

describe("voice agent", () => {
  it("has no way to reach the external database", () => {
    const fontes = readdirSync(PASTA, { recursive: true, encoding: "utf8" }).filter(
      (f) => f.endsWith(".ts") && !f.endsWith(".test.ts"),
    );
    expect(fontes).toContain("audioSocketBridge.ts");
    for (const ficheiro of fontes) {
      expect(readFileSync(join(PASTA, ficheiro), "utf8"), ficheiro).not.toMatch(BASE_EXTERNA);
    }
  });
});
