// @vitest-environment node
/** An account with no language and no company reads the installation's language (APP_LOCALE). */
import { afterEach, describe, expect, it, vi } from "vitest";

const estado = { userId: "", localeDaPessoa: undefined as string | undefined, localeDaEmpresa: null as string | null };

function cadeia(resultado: unknown) {
  const elo: Record<string, unknown> = {
    maybeSingle: async () => resultado,
    then: (ok: (v: unknown) => unknown) => Promise.resolve(resultado).then(ok),
  };
  for (const metodo of ["select", "eq", "in", "is", "order", "not"]) elo[metodo] = () => elo;
  return elo;
}

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [] }) }));
vi.mock("@/lib/impersonate/support", () => ({ readSupportContext: async () => null }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({
        data: { user: { id: estado.userId, user_metadata: { locale: estado.localeDaPessoa } } },
        error: null,
      }),
    },
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) =>
      cadeia({
        data:
          tabela === "user_organizations"
            ? estado.localeDaEmpresa
              ? [{ organization_id: "o", role: "admin", organizations: { locale: estado.localeDaEmpresa } }]
              : []
            : null,
        error: null,
      }),
  }),
}));

import { loadAuthUser } from "@/lib/auth/server";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";

async function idiomaDe(userId: string, instalacao: string | undefined, empresa: string | null, pessoa?: string) {
  Object.assign(estado, { userId, localeDaEmpresa: empresa, localeDaPessoa: pessoa });
  vi.stubEnv("APP_LOCALE", instalacao);
  return (await loadAuthUser())?.idioma;
}

afterEach(() => vi.unstubAllEnvs());

describe("language of an account with no company", () => {
  it("uses the installation's", async () => {
    expect(await idiomaDe("u1", "pt-PT", null)).toBe("pt-PT");
  });
  it("the company's wins over the installation's", async () => {
    expect(await idiomaDe("u2", "pt-PT", "es")).toBe("es");
  });
  it("the person's wins over both", async () => {
    expect(await idiomaDe("u3", "pt-PT", "es", "fr")).toBe("fr");
  });
  it("without APP_LOCALE stays in the default, as before", async () => {
    expect(await idiomaDe("u4", undefined, null)).toBe(IDIOMA_PADRAO);
  });
});
