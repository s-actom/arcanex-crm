import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/** The erasure work list holds identifiers of the person: server only. */
const O = "ec000000-0000-4000-8000-000000000001";
const ADMIN = "ec000000-0000-4000-8000-0000000000a1";

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values ('${ADMIN}','admin-ec@invariant.test');
    insert into public.organizations (id, slug, legal_name, display_name) values ('${O}','ec','EC','EC');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${ADMIN}','${O}','admin',now());
    insert into public.lgpd_apagamentos_pendentes (organization_id) values ('${O}');
  `);
});

describe("lgpd_apagamentos_pendentes", () => {
  it.each(["anon", "authenticated"])("%s cannot read it, not even the company's admin", (papel) => {
    expect(() =>
      sql(`set role ${papel}; set request.jwt.claims = '{"sub":"${ADMIN}","role":"${papel}"}';
        select count(*) from public.lgpd_apagamentos_pendentes;`),
    ).toThrow(/permission denied/);
  });

  it("the server reads it", () => {
    expect(sql(`set role service_role; select count(*) from public.lgpd_apagamentos_pendentes where organization_id='${O}';`))
      .toContain("1");
  });
});
