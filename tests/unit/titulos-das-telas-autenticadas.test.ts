import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Idioma } from "@/lib/i18n/idiomas";
import { metadadosDoCaso } from "@/lib/escalacao/metadados-do-caso";

const loadAuthUser = vi.hoisted(() => vi.fn<() => Promise<{ idioma: Idioma } | null>>());
vi.mock("@/lib/auth/server", () => ({ loadAuthUser }));

const CASO = "f53df52c-fd19-4c28-9c03-9c8a9e603f25";

beforeEach(() => {
  loadAuthUser.mockReset();
  loadAuthUser.mockResolvedValue({ idioma: "nl" });
});

describe("authenticated page titles", () => {
  it.each([
    ["nl", "Contactpersonen"], ["en", "Contacts"], ["pt-BR", "Contatos"],
  ] as const)("uses the resolved %s session language", async (idioma, title) => {
    loadAuthUser.mockResolvedValue({ idioma });
    const { tituloDaTelaAutenticada } = await import("@/lib/i18n/titulo-da-tela-autenticada");
    await expect(tituloDaTelaAutenticada((t) => t("Contatos"))).resolves.toEqual({ title });
  });

  it("keeps the previous title when a request has no authenticated viewer", async () => {
    loadAuthUser.mockResolvedValue(null);
    const { tituloDaTelaAutenticada } = await import("@/lib/i18n/titulo-da-tela-autenticada");
    await expect(tituloDaTelaAutenticada((t) => t("Contatos"))).resolves.toEqual({ title: "Contatos" });
  });

  it("localizes the case list title and preserves its other metadata", async () => {
    const { generateMetadata } = await import("@/app/app/ai/cases/page");
    await expect(generateMetadata({ searchParams: Promise.resolve({}) })).resolves.toEqual({
      ...metadadosDoCaso(null), title: "Zaken",
    });
  });

  it("keeps the existing metadata for a case link without reading the session", async () => {
    const { generateMetadata } = await import("@/app/app/ai/cases/page");
    await expect(generateMetadata({ searchParams: Promise.resolve({ caso: CASO }) })).resolves.toEqual(
      metadadosDoCaso(CASO),
    );
    expect(loadAuthUser).not.toHaveBeenCalled();
  });
});
