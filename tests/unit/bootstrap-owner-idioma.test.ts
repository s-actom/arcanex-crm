/** scripts/bootstrap-owner.ts stores the language the installer chose. */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { IDIOMAS } from "@/lib/i18n/idiomas";

const inserted = vi.hoisted(() => [] as Array<{ table: string; row: Record<string, unknown> }>);
const created = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: [] } }),
        createUser: async (input: Record<string, unknown>) => {
          created.push(input);
          return { data: { user: { id: "11111111-1111-4111-8111-111111111111" } } };
        },
      },
    },
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        is: () => query,
        maybeSingle: async () => ({ data: null }),
        single: async () => ({ data: { id: "22222222-2222-4222-8222-222222222222" } }),
        insert: (row: Record<string, unknown>) => {
          inserted.push({ table, row });
          return Object.assign(Promise.resolve({ error: null }), query);
        },
      };
      return query;
    },
  }),
}));

async function bootstrap(locale: string) {
  inserted.length = 0;
  created.length = 0;
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://db.invalid");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-key");
  vi.stubEnv("OWNER_EMAIL", "owner@example.invalid");
  vi.stubEnv("OWNER_PASSWORD", "test-password");
  vi.stubEnv("APP_LOCALE", locale);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  await import("@/scripts/bootstrap-owner");
  await vi.waitFor(() => expect(inserted.some((i) => i.table === "platform_admins")).toBe(true));
  return inserted.find((i) => i.table === "organizations")!.row.locale;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("bootstrap-owner language", () => {
  it.each([...IDIOMAS])("keeps %s", async (locale) => {
    expect(await bootstrap(locale)).toBe(locale);
    expect(created[0]).toMatchObject({ user_metadata: { locale } });
  });

  it("falls back to pt-BR for a language the product does not serve", async () => {
    expect(await bootstrap("xx")).toBe("pt-BR");
  });
});

// The installers normalise APP_LOCALE before anything reads it: a served
// language missing there is silently replaced by English.
describe.each(["selfhost-kit/install.sh", "selfhost-kit/install-single-server.sh"])("%s", (file) => {
  const fn = readFileSync(file, "utf8").match(/^codigo_do_idioma\(\) \{[\s\S]*?^\}/m)![0];
  const code = (value: string) =>
    execFileSync("bash", ["-c", `${fn}\ncodigo_do_idioma "$1" || printf rejected`, "_", value], { encoding: "utf8" });

  it.each([...IDIOMAS])("keeps %s", (locale) => {
    expect(code(locale)).toBe(locale);
  });

  it("rejects a language the product does not serve", () => {
    expect(code("xx")).toBe("rejected");
  });
});
