import { afterEach, describe, expect, it, vi } from "vitest";

describe("production default language", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("is English outside the test environment", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const { IDIOMA_PADRAO } = await import("@/lib/i18n/idiomas");
    expect(IDIOMA_PADRAO).toBe("en");
  });

  it("falls back to English for an unknown language in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const { normalizarIdioma } = await import("@/lib/i18n/idiomas");
    expect(normalizarIdioma("xx-YY")).toBe("en");
  });
});
