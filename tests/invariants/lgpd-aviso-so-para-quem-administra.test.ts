import { beforeAll, describe, expect, it } from "vitest";

import { countAs, sql } from "./gov-helpers";

/** Notices about a data subject request are for whoever administers the company. */
const O = "ea000000-0000-4000-8000-000000000001";
const PAPEIS = ["viewer", "agent", "manager", "admin"] as const;
const quem = (i: number) => `ea000000-0000-4000-8000-00000000000${i + 2}`;

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name) values ('${O}','ea','EA','EA');
    ${PAPEIS.map((papel, i) => `insert into auth.users (id, email) values ('${quem(i)}','${papel}-ea@invariant.test');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${quem(i)}','${O}','${papel}',now());`).join("\n")}
    insert into public.agent_inbox_items (organization_id, kind, title, ref_kind, ref_id, status) values
      ('${O}','other','copia','lgpd_request',gen_random_uuid(),'open'),
      ('${O}','job_dead','apagamento','lgpd_apagamento',gen_random_uuid(),'open'),
      ('${O}','other','outro aviso',null,null,'open');
  `);
});

describe("LGPD: notices about requests", () => {
  it.each(PAPEIS.map((papel, i) => [papel, i] as const))("%s", (papel, i) => {
    expect(countAs(quem(i), "select count(*) from public.agent_inbox_items where ref_kind like 'lgpd%';"))
      .toBe(papel === "admin" ? 2 : 0);
    expect(countAs(quem(i), "select count(*) from public.agent_inbox_items where title = 'outro aviso';")).toBe(1);
  });
});
