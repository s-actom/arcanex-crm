import { describe, expect, it } from "vitest";

import { validateCustomKey } from "@/lib/ai/provider-validators";
import { recursoConfere } from "@/lib/mcp/oauth/config";
import { apiTranscriptionProvider } from "@/lib/messaging/media/transcription";
import { semBarraFinal } from "@/lib/sem-barra-final";

/** O pior caso de `/\/+$/`: as barras não estão no fim. Com 200 mil, uma chamada levava 16 s. */
const HOSTIL = `ftp://x${"/".repeat(200_000)}a`;

describe("semBarraFinal", () => {
  it.each([
    ["https://x.com/v1///", "https://x.com/v1"],
    ["https://x.com/v1", "https://x.com/v1"],
    ["https://x.com//v1/", "https://x.com//v1"],
    ["///", ""],
    ["", ""],
  ])("%j vira %j", (entrada, saida) => expect(semBarraFinal(entrada)).toBe(saida));

  it("os endereços que vêm de fora não prendem o processo", async () => {
    const inicio = performance.now();
    expect(semBarraFinal(HOSTIL)).toBe(HOSTIL);
    expect(await validateCustomKey("k", HOSTIL)).toEqual({ ok: false, error: "base_url_invalida" });
    expect(recursoConfere(HOSTIL, "https://crm.exemplo.com/api/mcp")).toBe(false);
    apiTranscriptionProvider({ apiKey: "k", baseUrl: HOSTIL });
    expect(performance.now() - inicio).toBeLessThan(1000);
  });
});
