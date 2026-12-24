/**
 * Erasing a person never touches somebody else: a needle (e-mail, phone, name) counts only when it stands on its own.
 * `ana@` is inside `mariana@`, and one phone here ends in the other. The whole erasure path runs: cascade, queue,
 * worker passes over the raw webhook log.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { tratarFila } from "./lgpd-fila";

const id = (grupo: string, n: number) => `98510000-${grupo}-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id("0000", 1);
const ADMIN = id("3333", 1);
const ANA = { nome: "Ana", email: "ana@example.com", fone: "+5531988887777" };
const MARIANA = { nome: "Mariana", email: "mariana@example.com", fone: "+15531988887777" };
/** Not an ASCII address: the raw log looks it up as free text. */
const JOAO = "joão@example.com";
const MARIAJOAO = "mariajoão@example.com";

/** WhatsApp identifiers with no "@": they are looked up as words inside the raw body. */
const SEM_ARROBA = ["BR.13491208655302741918", "188887777:12", "abc123xyz"];
const um = (consulta: string) => sql(consulta).trim();
const contato = (n: number, p: { nome: string; email: string; fone: string | null }) => `
  insert into public.contacts (id, organization_id, name, email, phone_number)
    values ('${id("1111", n)}', '${ORG}', '${p.nome}', '${p.email}', ${p.fone ? `'${p.fone}'` : "null"});`;
/** The person's own request: its payload goes through the needle search and stays linked to them. */
const pedido = (n: number, payload: object) => `
  insert into public.lgpd_requests (organization_id, contact_id, request_type, source, status, due_at, request_payload)
    values ('${ORG}', '${id("1111", n)}', 'data_request', 'manual', 'refused', now(), '${JSON.stringify(payload)}');`;
const bruto = (n: number, corpo: string) => `
  insert into public.webhook_events_log (id, organization_id, provider, raw_body, status)
    values ('${id("2222", n)}', '${ORG}', 'generic', '${corpo}', 'processed');`;
const corpoDe = (n: number) => um(`select coalesce(raw_body, '') from public.webhook_events_log where id = '${id("2222", n)}'`);
const payloadDe = (n: number) => um(`select request_payload::text from public.lgpd_requests where organization_id = '${ORG}' and contact_id = '${id("1111", n)}'`);
const daMariana = () =>
  um(`select jsonb_build_object(
      'contact', (select to_jsonb(c) - 'updated_at' from public.contacts c where id = '${id("1111", 2)}'),
      'request', (select request_payload from public.lgpd_requests where organization_id = '${ORG}' and contact_id = '${id("1111", 2)}'),
      'event', (select payload from public.event_log where organization_id = '${ORG}' and event_type = 'teste.da_mariana'),
      'notice', (select title || ' ' || body from public.agent_inbox_items where organization_id = '${ORG}' and title like 'Aviso da Mariana%'),
      'raw', (select raw_body from public.webhook_events_log where id = '${id("2222", 2)}'))::text`);

const DELA = `${MARIANA.nome} ${MARIANA.email} ${MARIANA.fone}`;

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name) values ('${ORG}', 'inv-agulha', 'A', 'A');
    insert into auth.users (id, email) values ('${ADMIN}', 'agulha-admin@invariant.test');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${ADMIN}', '${ORG}', 'admin', now());
    ${contato(1, ANA)}
    ${contato(2, MARIANA)}
    ${contato(3, { nome: "João", email: JOAO, fone: null })}
    ${contato(4, { nome: "Maria Rosa", email: "rosa@example.com", fone: null })}
    ${pedido(4, { full: "para Maria Rosa, hoje", longerName: "Maria Rosalina" })}
    -- Somebody else with the very same full name: two people.
    ${contato(5, { nome: "Maria Rosa", email: "outra.rosa@example.com", fone: null })}
    ${pedido(5, { full: "para Maria Rosa, hoje", own: "Maria Rosa" })}
    ${pedido(1, {
      own: `${ANA.email} ${ANA.fone}`,
      upper: "Write to <ANA@Example.com>, please.",
      link: "mailto:ana@example.com",
      digits: "wa 005531988887777",
      nested: { deep: ["ana@example.com."] },
      name: "Ana",
      banana: "Banana da Madeira",
      glueNumber: "apto 12 (31) 98888-7777",
      // His number without the country code, punctuated, as a JSON number, and his address as a key.
      local: "(31) 98888-7777",
      plain: "31988887777",
      asNumber: 5531988887777,
      byKey: { "ana@example.com": "x", kept: 1 },
      glued: "-ana@example.com_",
      neighbour: MARIANA.email,
      longer: MARIANA.fone,
      other: "ana@example.com.br",
      another: "Mariana",
    })}
    ${pedido(2, { note: DELA })}
    insert into public.event_log (organization_id, event_type, entity_kind, payload)
      values ('${ORG}', 'teste.da_mariana', 'contact', jsonb_build_object('text', '${DELA}'));
    insert into public.agent_inbox_items (organization_id, kind, title, body) values ('${ORG}', 'other', 'Aviso da Mariana', '${DELA}');
    ${bruto(1, `{"from":"${ANA.email}","phone":"${ANA.fone}"}`)}
    ${bruto(2, `{"from":"${MARIANA.email}","phone":"${MARIANA.fone}"}`)}
    ${bruto(3, `{"from":"${JOAO}"}`)}
    ${bruto(4, `{"from":"${MARIAJOAO}"}`)}
    ${SEM_ARROBA.map((lid, i) => `
      insert into public.contacts (id, organization_id, name, source_metadata) values ('${id("1111", 10 + i)}', '${ORG}', 'Sem Telefone ${i}', '{"waha_lid":"${lid}"}');
      ${bruto(10 + i, `{"from":"${lid}"}`)}
      ${bruto(20 + i, `{"from":"x${lid}9"}`)}`).join("")}
  `);
});

describe("erasing one person leaves the look-alike alone", () => {
  it("Ana and João go everywhere; Mariana and Mariajoão stay byte for byte", () => {
    const antes = daMariana();
    const outra = corpoDe(4);
    // The anonymise route: the transactional step as the administrator, then the server cascade.
    for (const n of [1, 3, 4, 10, 11, 12]) {
      sql(`set request.jwt.claims = '{"sub":"${ADMIN}","role":"authenticated"}';
           select public.fn_lgpd_anonymize_contact('${ORG}', '${id("1111", n)}');
           select public.fn_lgpd_cascade_redact_contact('${ORG}', '${id("1111", n)}', null);`);
    }
    tratarFila();

    const dela = JSON.parse(payloadDe(1)) as Record<string, unknown>;
    expect(dela).toMatchObject({ own: null, upper: null, link: null, digits: null, nested: { deep: [null] }, name: null });
    expect(dela).toMatchObject({ local: null, plain: null, asNumber: null, glued: null, glueNumber: null });
    expect(dela.byKey).toEqual({ kept: 1 });
    expect(dela).toMatchObject({
      neighbour: MARIANA.email,
      longer: MARIANA.fone,
      other: "ana@example.com.br",
      another: "Mariana",
      banana: "Banana da Madeira",
    });
    expect(JSON.parse(payloadDe(4))).toEqual({ full: null, longerName: "Maria Rosalina" });
    expect(JSON.parse(payloadDe(5))).toEqual({ full: "para Maria Rosa, hoje", own: "Maria Rosa" });
    for (const i of [0, 1, 2]) {
      expect(corpoDe(10 + i), SEM_ARROBA[i]).toBe("");
      expect(corpoDe(20 + i), SEM_ARROBA[i]).toContain(`x${SEM_ARROBA[i]}9`);
    }
    expect(corpoDe(1)).toBe("");
    expect(corpoDe(3)).toBe("");
    expect(daMariana()).toBe(antes);
    expect(corpoDe(4)).toBe(outra);
  });
});

/** The same national number belongs to somebody else under another country code. */
const PT = "351912345678";
const BR = "5531988887777";
it.each<[string, string, boolean]>([
  [PT, "912345678", true],
  [PT, "912 345 678", true],
  [PT, "tel: 912-345-678.", true],
  [PT, "apto 12 912345678", true],
  [PT, "+351 912 345 678", true],
  [PT, "00351 912345678", true],
  [BR, "(31) 98888-7777", true],
  [BR, "apto 12 (31) 98888-7777", true],
  [BR, "+55 31 98888-7777", true],
  [PT, "+34 912 345 678", false],
  [PT, "0034 912345678", false],
  [PT, "+244 912 345 678", false],
  [PT, "+34-912-345-678", false],
  [PT, "tel +34 (912) 345 678", false],
  [BR, "+1 31988887777", false],
  [BR, "001 31988887777", false],
  [BR, "+1 (31) 98888-7777", false],
  // Accepted limit: digits with neither "+" nor "00" before the number read as any other number ("4471 31988887777").
])("needle %s in «%s»: %s", (agulha, texto, apanha) => {
  expect(um(`select public.fn_lgpd_cita('${texto}', array['${agulha}'])`)).toBe(apanha ? "t" : "f");
});
