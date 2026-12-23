/**
 * 9838 — READ-ONLY PLATFORM SUPPORT READS THE NOTICES FOR ADMINISTRATORS AND WRITES NONE, even through the database API
 * and even when the same person is an agent of the company.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { countAs, sql, writeCountAs } from "./gov-helpers";

const ORG = "98380000-0000-4000-8000-000000000001";
const APOIO = "98380000-0000-4000-8000-0000000000a1"; // support_readonly + agent of the company
const PLENO = "98380000-0000-4000-8000-0000000000a2"; // full platform admin, also an agent of the company
const ADMIN = "98380000-0000-4000-8000-0000000000a3";
const KINDS = ["lgpd_request", "lgpd_apagamento", "money_repair"];
const aviso = (ref: string) =>
  `insert into public.agent_inbox_items (organization_id, kind, severity, title, ref_kind)
     values ('${ORG}', 'other', 'info', 'aviso ' || gen_random_uuid(), '${ref}')`;
const fechar = (ref: string) =>
  `update public.agent_inbox_items set status = 'resolved' where organization_id = '${ORG}' and ref_kind = '${ref}'`;
const contar = (ref: string) =>
  `select count(*) from public.agent_inbox_items where organization_id = '${ORG}' and ref_kind = '${ref}'`;

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${APOIO}', 'apoio-9838@invariant.test'), ('${PLENO}', 'pleno-9838@invariant.test'), ('${ADMIN}', 'admin-9838@invariant.test')
      on conflict do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values ('${ORG}', 'inv-9838', 'I', 'I') on conflict do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${APOIO}', '${ORG}', 'agent', now()), ('${PLENO}', '${ORG}', 'agent', now()), ('${ADMIN}', '${ORG}', 'admin', now()) on conflict do nothing;
    delete from public.platform_admins where user_id in ('${APOIO}', '${PLENO}');
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason) values
      ('${APOIO}', '${PLENO}', 'support_readonly', false, 'invariant 9838'),
      ('${PLENO}', '${PLENO}', 'full', false, 'invariant 9838');
    ${KINDS.map((k) => aviso(k) + ";").join("\n")}
  `);
});

describe.each(KINDS)("aviso %s", (ref) => {
  it("o apoio só de leitura vê, mas não fecha, não cria e não apaga", () => {
    expect(countAs(APOIO, contar(ref))).toBeGreaterThan(0);
    expect(writeCountAs(APOIO, fechar(ref))).toBe(0);
    expect(writeCountAs(APOIO, aviso(ref))).toBe(0);
    expect(writeCountAs(APOIO, `delete from public.agent_inbox_items where organization_id = '${ORG}' and ref_kind = '${ref}'`)).toBe(0);
  });

  it.each([["o admin da empresa", ADMIN], ["o administrador pleno da plataforma", PLENO]])("%s fecha", (_q, quem) => {
    expect(writeCountAs(quem, fechar(ref))).toBeGreaterThan(0);
  });
});
