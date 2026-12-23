import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { MANTIDAS, TRATADA_NA_9804 } from "./lgpd-colunas-decisoes";
import { CHAMADA, CONTATO, ORG, TELEFONE, residuo, semear, tratarFila } from "./lgpd-colunas-semeadura";

/**
 * DELETING the record must not leave the person behind: the rows that survive it
 * (deals, calls, tasks, proposals, queues) lose the link AND the text.
 */

/** What outlives a delete by design; same reasons as in the column inventory. */
const PESSOA = [
  "voice_calls.peer_phone",
  "voice_calls.transcript",
  "crm_leads.title",
  "crm_leads.lost_reason",
  "crm_tasks.title",
  "crm_proposals.titulo",
  "crm_proposals.destinatario_nome",
  "calendar_appointments.participant_name",
  "calendar_appointments.title",
  "webhook_lead_captures.captured_phone",
  "event_log.payload",
];

/** Left after a delete beyond the column inventory, each with its reason. */
const SOBREVIVE_POR_DESENHO: string[] = [
  "api_audit_log.metadata", // deleting a record never touches the audit trail
  "calendar_appointments.google_etag", // opaque version tag issued by Google
  "lgpd_ficheiros_do_apagamento.object_path", // the files still to be deleted; goes with the last of them
  "lgpd_requests.request_payload", // the request is the proof; identifiers are removed, the rest stays
  "lgpd_requests.result",
  "orders.payload", // items and amounts stay; customer and address keys are removed
];

describe("LGPD: deleting the record", () => {
  let antes: string[] = [];
  beforeAll(() => {
    semear();
    // A call made before the record existed: same number, no link.
    sql(`set session_replication_role = replica;
         insert into public.voice_calls (id, organization_id, peer_phone, direction, status, provider)
         values (gen_random_uuid(), '${ORG}', '${TELEFONE}', 'inbound', 'ended', 'wacalls');`);
    // Proposals are always created from a deal; the generic seed's link-less rows cannot exist.
    sql(`delete from public.crm_proposals where organization_id='${ORG}' and lead_id is null and contact_id is null;`);
    antes = residuo();
    sql(`select public.fn_apagar_contato_com_historico('${CONTATO}','${ORG}');`);
    tratarFila();
  }, 600_000);

  it("control: the record is gone and the person was there before", () => {
    expect(sql(`select count(*) from public.contacts where id='${CONTATO}'`)).toBe("0");
    for (const c of PESSOA) expect(antes).toContain(c);
  });

  it("no surviving row holds the person", () => {
    const depois = residuo();
    expect(PESSOA.filter((c) => depois.includes(c))).toEqual([]);
  });

  it("the whole residue of the database is on the justified list", () => {
    const justificadas = new Set([...MANTIDAS, ...TRATADA_NA_9804, ...SOBREVIVE_POR_DESENHO]);
    expect(residuo().filter((c) => !justificadas.has(c))).toEqual([]);
  });

  it("no call keeps the number, linked or not", () => {
    expect(sql(`select count(*) from public.voice_calls where organization_id='${ORG}' and peer_phone ~ '912999777'`)).toBe("0");
    expect(sql(`select count(*) from public.voice_calls where id='${CHAMADA}'`)).toBe("1");
  });
});
