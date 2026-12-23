import { beforeAll, describe, expect, it } from "vitest";

import { IDIOMAS } from "@/lib/i18n/idiomas";
import { paisesOferecidos } from "@/lib/legal/perfil-do-pais";
import { MOEDAS_SERVIDAS } from "@/lib/money";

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

  const withRegion = (region: Record<string, unknown>) =>
    asAdmin + create("pt-PT").replace(`"locale":"pt-PT"`, `"locale":"pt-PT",${JSON.stringify(region).slice(1, -1)}`);
  const REGION = "select timezone || '|' || currency || '|' || coalesce(country, '-') from public.organizations";
  const DEFAULTS = "America/Sao_Paulo|BRL|-";

  it.each([
    ["timezone", "Mars/Base"],
    ["currency", "XXX"],
    ["country", "ZZ"],
  ])("refuses a %s the route refuses", (key, value) => {
    expect(() => sql(`${withRegion({ [key]: value })} rollback;`)).toThrow(/regiao_invalida/);
  });

  it("accepts every currency and country the route accepts", () => {
    const values = [
      ...MOEDAS_SERVIDAS.map((currency) => ({ currency })),
      ...paisesOferecidos().map((p) => ({ country: p.codigo })),
    ];
    for (const region of values) sql(`${withRegion(region)} rollback;`);
  });

  it("an empty value is an absent value", () => {
    const script = withRegion({ timezone: "", currency: "", country: "" });
    expect(lastRow(sql(`${script} ${REGION} where slug = 'probe-9828'; rollback;`))).toBe(DEFAULTS);
  });

  it("touches no other organization", () => {
    const others = `select string_agg(id || timezone || currency || coalesce(country, '-'), ',' order by id)
      from public.organizations where slug <> 'probe-9828';`;
    const before = lastLine(sql(others));
    const out = sql(`${withRegion({ timezone: "Europe/Lisbon", currency: "EUR", country: "PT" })} ${others} rollback;`);
    expect(lastRow(out)).toBe(before);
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
  const byAgency = (region?: Record<string, string>) => `
      begin;
      update public.organizations set locale = 'pt-PT', status = 'active' where id = '${GOV_ORG}';
      insert into public.platform_config (chave, valor) values ('MODULO_AGENCIAS', 'ligado')
        on conflict (chave) do update set valor = 'ligado';
      insert into public.agencia_configuracoes (organization_id, habilitada, limite_clientes)
        values ('${GOV_ORG}', true, 10)
        on conflict (organization_id) do update set habilitada = true, limite_clientes = 10;
      insert into auth.sessions (id, user_id) values ('${SESSION}', '${GOV_ADMIN}') on conflict (id) do nothing;
      select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","session_id":"${SESSION}","aal":"aal2"}', true);
      select public.fn_agencia_criar_cliente('${GOV_ORG}', '${KEY}', 'Probe', 'probe-9828'${
        region ? `, '${JSON.stringify(region)}'::jsonb` : ""
      });`;
  const REGION = "select timezone || '|' || currency || '|' || coalesce(country, '-') from public.organizations";

  it("is born in the agency's language", () => {
    expect(born(byAgency())).toBe("pt-PT|Encomendas");
  });

  it("stores the region it is given, and only on the new company", () => {
    const region = { timezone: "Europe/Lisbon", currency: "EUR", country: "PT" };
    const out = sql(`${byAgency(region)}
      ${REGION} where slug = 'probe-9828';
      ${REGION} where id = '${GOV_ORG}';
      rollback;`).replace(/\nROLLBACK$/, "").split("\n");
    expect(out.at(-2)).toBe("Europe/Lisbon|EUR|PT");
    expect(out.at(-1)).not.toBe("Europe/Lisbon|EUR|PT");
  });

  it("refuses a region the product does not serve", () => {
    expect(() => sql(`${byAgency({ timezone: "Mars/Base" })} rollback;`)).toThrow(/regiao_invalida/);
  });
});
