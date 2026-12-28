import { beforeAll, describe, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_ORG, GOV_SESSION, seedGov, sql } from "./gov-helpers";

/**
 * E06. A call logged before the contact record existed has no `contact_id`. If
 * the number then belongs to a contact marked personal, the call must stay out
 * of the lists like every other call of that contact (migration 9816).
 */
const chamada = (id: string, numero: string) => `
  insert into public.voice_calls
    (id, organization_id, channel_session_id, contact_id, wacalls_call_id, direction, peer_phone, status)
  values (gen_random_uuid(), '${GOV_ORG}', '${GOV_SESSION}', null, '${id}', 'inbound', '${numero}', 'ended');`;

const escondida = (id: string) =>
  sql(`select public.contato_pessoal(v) from public.voice_calls v where v.wacalls_call_id = '${id}';`);

beforeAll(() => {
  seedGov();
  sql(`
    ${chamada("e06-principal", "5531988887777")}
    ${chamada("e06-sem-nono", "553188887777")}
    ${chamada("e06-extra", "+351 912 345 678")}
    ${chamada("e06-estranho", "5531977776666")}
    insert into public.contacts (id, organization_id, display_name, phone_number, is_personal, personal_owner_user_id)
    values ('e0600000-0000-4000-8000-000000000001', '${GOV_ORG}', 'Pessoal', '+5531988887777', true, '${GOV_AGENT_A}');
    insert into public.contact_phones (organization_id, contact_id, phone_number)
    values ('${GOV_ORG}', 'e0600000-0000-4000-8000-000000000001', '+351912345678');
  `);
});

describe("calls with no contact record and a personal number (E06)", () => {
  it.each(["e06-principal", "e06-sem-nono", "e06-extra"])("hides %s", (id) => {
    expect(escondida(id)).toBe("t");
  });

  it("keeps a number that belongs to nobody personal", () => {
    expect(escondida("e06-estranho")).toBe("f");
  });
});
