import { beforeAll, describe, expect, it } from "vitest";

import { IDIOMAS } from "@/lib/i18n/idiomas";

import { GOV_ADMIN, GOV_ORG, lastLine, seedGov, sql } from "./gov-helpers";

// Organizations created by the platform admin or by an agency must be born in their
// language: the default pipeline is seeded at insert time.

const KEY = "98280000-0000-4000-8000-000000000001";
const SESSION = "98280000-0000-4000-8000-000000000002";

const request = (locale: string | null) =>
  JSON.stringify({
    display_name: "Probe",
    slug: "probe-9828",
    owner_email: "owner-9828@invariant.test",
    ...(locale === null ? {} : { locale }),
  });

const create = (locale: string | null) => `
  select public.fn_create_tenant_with_owner('${GOV_ADMIN}', '${KEY}', '${request(locale)}'::jsonb, '${"ab".repeat(32)}');`;

const BORN = `
  select o.locale || '|' || p.name
    from public.organizations o
    join public.crm_pipelines p on p.organization_id = o.id and p.is_default
   where o.slug = 'probe-9828';`;

const asAdmin = `
  begin;
  insert into public.platform_admins (user_id, granted_by, scope, reason)
    values ('${GOV_ADMIN}', '${GOV_ADMIN}', 'full', 'language probe')
    on conflict (user_id) do update set scope = 'full', revoked_at = null;`;

/** The last row printed, past psql's command tag. */
const lastRow = (out: string) => lastLine(out.replace(/\nROLLBACK$/, ""));
const born = (script: string) => lastRow(sql(`${script} ${BORN} rollback;`));

beforeAll(() => {
  seedGov();
});

describe("organization created by the platform admin", () => {
  it("pt-PT is born with the European Portuguese pipeline", () => {
    expect(born(asAdmin + create("pt-PT"))).toBe("pt-PT|Encomendas");
  });

  it.each([...IDIOMAS])("accepts the served language %s", (locale) => {
    expect(born(asAdmin + create(locale)).split("|")[0]).toBe(locale);
  });

  it("stores the time zone, currency and country it is given", () => {
    const script =
      asAdmin +
      create("pt-PT").replace(
        `"locale":"pt-PT"`,
        `"locale":"pt-PT","timezone":"Europe/Lisbon","currency":"EUR","country":"PT"`,
      );
    const out = sql(`${script}
      select timezone || '|' || currency || '|' || country from public.organizations where slug = 'probe-9828';
      rollback;`);
    expect(lastRow(out)).toBe("Europe/Lisbon|EUR|PT");
  });

  it("a request without a language keeps working", () => {
    expect(born(asAdmin + create(null))).toBe("en|Orders");
  });

  it("refuses a language the product does not serve", () => {
    expect(() => sql(`${asAdmin} ${create("xx")} rollback;`)).toThrow(/idioma_invalido/);
  });

  it("replaying the same key returns the same organization", () => {
    const out = sql(`${asAdmin} ${create("pt-PT")} ${create("pt-PT")}
      select count(*) from public.organizations where slug = 'probe-9828';
      rollback;`);
    const lines = out.split("\n");
    const [first, second] = lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
    expect(second).toMatchObject({ id: first.id, created: false });
    expect(lastRow(out)).toBe("1");
  });
});

describe("organization created by an agency", () => {
  it("is born in the agency's language", () => {
    const script = `
      begin;
      update public.organizations set locale = 'pt-PT', status = 'active' where id = '${GOV_ORG}';
      insert into public.platform_config (chave, valor) values ('MODULO_AGENCIAS', 'ligado')
        on conflict (chave) do update set valor = 'ligado';
      insert into public.agencia_configuracoes (organization_id, habilitada, limite_clientes)
        values ('${GOV_ORG}', true, 10)
        on conflict (organization_id) do update set habilitada = true, limite_clientes = 10;
      insert into auth.sessions (id, user_id) values ('${SESSION}', '${GOV_ADMIN}') on conflict (id) do nothing;
      select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","session_id":"${SESSION}","aal":"aal2"}', true);
      select public.fn_agencia_criar_cliente('${GOV_ORG}', '${KEY}', 'Probe', 'probe-9828');`;
    expect(born(script)).toBe("pt-PT|Encomendas");
  });
});
