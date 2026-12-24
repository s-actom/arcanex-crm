import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: {} }));

import { horasDaLigacaoDoExport } from "@/lib/lgpd/validade-da-ligacao";

afterEach(() => vi.unstubAllEnvs());

describe("export link life", () => {
  it.each([["9999", 168], ["24", 24], ["", 72]])("LGPD_EXPORT_EXPIRES_HOURS=%s gives %i h", (valor, horas) => {
    vi.stubEnv("LGPD_EXPORT_EXPIRES_HOURS", valor);
    expect(horasDaLigacaoDoExport()).toBe(horas);
  });
});
