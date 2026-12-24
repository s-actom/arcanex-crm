// @vitest-environment node
/** The integration screens read the resolved language (person, company, installation), not only the person's. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { traduzir } from "@/lib/i18n/dicionario";

vi.mock("@/lib/instalacao/porta-de-modulo", () => import("@/tests/helpers/module-door-readable"));
vi.mock("@/lib/instalacao/modulos", async (original) => ({
  ...(await original<object>()),
  moduloLigado: async () => true,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/app/integrations",
}));
vi.mock("next/headers", () => ({ headers: async () => ({ get: () => null }) }));
vi.mock("@/lib/auth/server", () => ({
  // No language of their own: `idioma` carries the company's or the installation's.
  loadAuthUser: async () => ({ id: "u", support: null, is_platform_admin: false, locale: null, idioma: "es" }),
  resolveActiveOrg: async () => ({ orgId: "org-1", role: "admin" }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from() {
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        maybeSingle: async () => ({ data: null, error: null }),
      };
      return consulta;
    },
  }),
}));

import LojaIntegrada from "@/app/app/integrations/loja-integrada/page";
import Nuvemshop from "@/app/app/integrations/nuvemshop/page";
import Yampi from "@/app/app/integrations/yampi/page";

describe("integration screens for someone without a language of their own", () => {
  it.each([
    ["loja-integrada", () => LojaIntegrada(), "Endereço do webhook"],
    ["nuvemshop", () => Nuvemshop({ searchParams: Promise.resolve({}) } as never), "Abrir a fonte no Conhecimento"],
    ["yampi", () => (Yampi as () => ReturnType<typeof Yampi>)(), "Configuração do Webhook"],
  ])("%s", async (_nome, pagina, frase) => {
    expect(traduzir(frase, "es")).not.toBe(frase);
    expect(renderToStaticMarkup(await pagina())).toContain(traduzir(frase, "es"));
  });
});
