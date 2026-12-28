/**
 * The raw webhook log keeps nobody in any column once a delivery is emptied: not in the body, not in the id the
 * channel gave the message (`false_<number>@c.us_<id>`) and not in the error text. Emptied means the 7-day retention
 * for everyone, and the pass of the erasure for who asked. The rows themselves stay 90 days, as counts.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { tratarFila } from "./lgpd-fila";

const O = "ea000000-0000-4000-8000-000000000001";
const id = (n: number) => `ea000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const um = (q: string) => sql(q).trim();

const APAGADA = { ficha: id(1), numero: "5511987650001", lid: "881234567890001" };
const ANONIMA = { ficha: id(2), numero: "5511987650002", lid: "881234567890002" };
const FICA = { ficha: id(3), numero: "5511987650003", lid: "881234567890003" };

/** A delivery exactly as the WAHA route files it, `dias` old. */
const entrega = (n: number, corpo: string, idDoCanal: string, status = "processed", erro: string | null = null, dias = 1) => `
  insert into public.webhook_events_log (id, organization_id, provider, webhook_path_token, headers, raw_body, payload_parsed,
      signature_header, valid_signature, event_type, external_id, status, error_message, received_at)
    values ('${id(n)}','${O}','waha','tok','{"x-forwarded-for":"10.0.0.1"}','{"id":"${idDoCanal}","from":"${corpo}"}',
      '{"id":"${idDoCanal}","from":"${corpo}"}','sig',true,'message','${idDoCanal}','${status}',${erro ? `'${erro}'` : "null"},
      now() - interval '${dias} days');`;
/** Rows where any column, whatever it is, still holds one of the texts. */
const citam = (...textos: string[]) =>
  um(`select coalesce(string_agg(right(w.id::text, 3), ',' order by w.id), '') from public.webhook_events_log w
       where w.organization_id = '${O}' and to_jsonb(w)::text ~ '${textos.join("|")}'`);
const linha = (n: number, colunas: string) =>
  um(`select concat_ws('|', ${colunas}) from public.webhook_events_log where id = '${id(n)}'`);
/** What `podarArquivoDeWebhooks` sends. */
const reter = () => sql(`update public.webhook_events_log set raw_body = null, payload_parsed = null, headers = null, archived_at = now()
    where organization_id = '${O}' and archived_at is null and received_at < now() - interval '7 days';`);
const passar = () => {
  for (let i = 0; i < 50; i++) {
    if (!/"resta": true/.test(sql("select public.fn_lgpd_esvaziar_arquivo_passo(3000, 2);"))) return;
  }
  throw new Error("the pass never ended");
};

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name, country) values ('${O}','ea','EA','EA','BR');
    ${[APAGADA, ANONIMA, FICA].map((p) => `insert into public.contacts (id, organization_id, name, phone_number, source_metadata)
      values ('${p.ficha}','${O}','P','+${p.numero}','{"waha_lid":"${p.lid}@lid"}');`).join("\n")}
    ${entrega(101, `${APAGADA.numero}@c.us`, `false_${APAGADA.numero}@c.us_3EB0A1`)}
    ${entrega(102, `${APAGADA.numero}@c.us`, `true_${APAGADA.lid}@lid_3EB0A2`, "error", `handler: refused +${APAGADA.numero} twice`)}
    ${entrega(103, `${APAGADA.numero}@c.us`, `false_120363000000000001@g.us_3EB0A3_${APAGADA.numero}@c.us`, "received")}
    ${entrega(104, `${APAGADA.numero}@c.us`, `true_${APAGADA.numero}@c.us_3EB0A4`, "processed", null, 30)}
    ${entrega(105, `${ANONIMA.numero}@c.us`, `false_${ANONIMA.numero}@c.us_3EB0B1`)}
    ${entrega(106, `${ANONIMA.numero}@c.us`, `${ANONIMA.numero}@c.us`, "processed", null, 30)}
    ${entrega(107, `${FICA.numero}@c.us`, `false_${FICA.numero}@c.us_3EB0C1`)}
    ${entrega(108, `${FICA.numero}@c.us`, `false_${FICA.numero}@c.us_3EB0C2`, "error", `contrato_violado: payload.from, ${FICA.numero}@c.us`, 30)}
    ${entrega(109, "loja", "order/created:9001", "error", "loja sem token 401", 30)}
  `);
});

describe("the 7-day retention leaves no address behind, for anybody", () => {
  beforeAll(() => { reter(); });

  it("control: before it, a delivery still carries the person", () => {
    expect(citam(APAGADA.numero, APAGADA.lid)).toBe("101,102,103");
  });

  it("an emptied row holds no number, in any column", () => {
    expect(um(`select count(*) from public.webhook_events_log
                where organization_id = '${O}' and archived_at is not null and to_jsonb(webhook_events_log)::text ~ '55119876|@'`)).toBe("0");
  });

  it("the message id, the type and the outcome stay: the log still answers how many and which", () => {
    expect(linha(104, "external_id, event_type, status")).toBe("true__3EB0A4|message|processed");
    expect(linha(106, "external_id is null, event_type")).toBe("t|message");
    expect(linha(108, "external_id, error_message")).toBe("false__3EB0C2|contrato_violado: payload.from, […]");
  });

  it("what is no address is not touched", () => {
    expect(linha(109, "external_id, error_message")).toBe("order/created:9001|loja sem token 401");
  });
});

describe("who was erased, and who was anonymised, is in no column after the pass", () => {
  beforeAll(() => {
    sql(`insert into public.lgpd_requests (id, organization_id, request_type, source, contact_id, status, due_at)
           values ('${id(301)}','${O}','redact','manual','${ANONIMA.ficha}','processing', now());
         select public.fn_lgpd_cascade_redact_contact('${O}','${ANONIMA.ficha}',null);
         delete from public.contacts where id = '${APAGADA.ficha}';`);
    // The worker's mark, written after the erasure of the record.
    sql(`update public.lgpd_requests set result = '{"aguarda_vinculos":true,"contact_id":"${ANONIMA.ficha}"}' where id = '${id(301)}';`);
  });

  it("the request does not close, and nobody is told, while the raw log still holds the person", () => {
    sql(`update public.event_log set status='done' where organization_id='${O}' and status in ('pending','processing');`);
    tratarFila(100, { semArquivo: true });
    expect(citam(ANONIMA.numero)).toBe("105");
    expect(um(`select status from public.lgpd_requests where id = '${id(301)}'`)).toBe("processing");
  });

  it("after the pass only the delivery not processed yet still carries the erased one, and the request closes", () => {
    passar();
    expect(citam(ANONIMA.numero, ANONIMA.lid)).toBe("");
    expect(citam(APAGADA.numero, APAGADA.lid)).toBe("103");
    sql("select public.fn_lgpd_concluir_pedidos();");
    expect(um(`select status from public.lgpd_requests where id = '${id(301)}'`)).toBe("completed");
  });

  it("another erasure queued later does not hold a request that came before", () => {
    sql(`update public.lgpd_requests set status='processing', completed_at=null, result = result || '{"aguarda_vinculos":true}' where id='${id(301)}';`);
    sql(`insert into public.lgpd_arquivo_a_esvaziar (organization_id, telefone, so_sem_outra_ficha) values ('${O}','+5511900000000', true);
         select public.fn_lgpd_concluir_pedidos();`);
    expect(um(`select status from public.lgpd_requests where id = '${id(301)}'`)).toBe("completed");
  });

  it("the pending delivery is emptied whole when it closes", () => {
    sql(`update public.webhook_events_log set status='dead', error_message='gave up on ${APAGADA.numero}@c.us' where id='${id(103)}';`);
    expect(citam(APAGADA.numero, APAGADA.lid)).toBe("");
    expect(linha(103, "external_id, status, archived_at is not null, error_message")).toBe("false__3EB0A3_|dead|t|gave up on […]");
  });

  it("who asked for nothing keeps the delivery of yesterday", () => {
    expect(citam(FICA.numero)).toBe("107");
    expect(linha(107, "raw_body is not null, external_id")).toBe(`t|false_${FICA.numero}@c.us_3EB0C1`);
  });

  it("a receipt that arrives after the erasure leaves with the 7-day retention", () => {
    sql(entrega(110, `${ANONIMA.numero}@c.us`, `true_${ANONIMA.numero}@c.us_3EB0B9`, "processed", null, 8));
    expect(citam(ANONIMA.numero)).toBe("110");
    reter();
    expect(citam(ANONIMA.numero)).toBe("");
  });
});

describe("the number is shared with another record: only the number stays", () => {
  const DUPLA = { numero: "5511987650011", lid: "881234567890011", email: "sai@exemplo.test" };

  it("the e-mail and the lid of the deleted record are still erased", () => {
    sql(`
      insert into public.contacts (id, organization_id, name, phone_number, email, source_metadata)
        values ('${id(11)}','${O}','P','+${DUPLA.numero}','${DUPLA.email}','{"waha_lid":"${DUPLA.lid}@lid"}');
      insert into public.contacts (id, organization_id, name, phone_number, is_merged_into)
        values ('${id(12)}','${O}','Q','+${DUPLA.numero}','${FICA.ficha}');
      ${entrega(121, `${DUPLA.numero}@c.us`, "false_x_3EB0D1")}
      ${entrega(122, `${DUPLA.lid}@lid`, "false_x_3EB0D2")}
      ${entrega(123, DUPLA.email, "false_x_3EB0D3")}
      delete from public.contacts where id = '${id(11)}';`);
    passar();
    expect(citam(DUPLA.numero, DUPLA.lid, DUPLA.email)).toBe("121");
  });
});
