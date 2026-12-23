/** F15: whoever copies the install example must not pin a model with an announced end, and boot warns. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fimAnunciado } from "@/lib/ai/modelos-com-fim";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function avisosNoArranque(modelo: string): Promise<unknown[][]> {
  vi.resetModules();
  vi.stubEnv("OPENAI_REALTIME_MODEL", modelo);
  const { logger } = await import("@/lib/logger");
  const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  await import("@/workers/voice-agent/audioSocketBridge");
  return warn.mock.calls.filter((c) => String(c[0]).includes("OPENAI_REALTIME_MODEL"));
}

describe("realtime model in the voice install", () => {
  it("the example names a model with no announced end", () => {
    const exemplo = readFileSync(join(process.cwd(), ".env.voip.example"), "utf8");
    const modelo = /^OPENAI_REALTIME_MODEL=(\S+)/m.exec(exemplo)?.[1];
    expect(modelo).toBeTruthy();
    expect(fimAnunciado(modelo!)).toBeFalsy();
  });

  it("warns at boot when the environment names a model being switched off", async () => {
    expect(await avisosNoArranque("gpt-realtime")).toHaveLength(1);
    expect(await avisosNoArranque("gpt-realtime-2.1")).toHaveLength(0);
  });
});
