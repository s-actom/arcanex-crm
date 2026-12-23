/**
 * 9804 — THE RAW WEBHOOK ARCHIVE IS READ BY ADMINS ONLY, AND ERASURE REACHES IT.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { GOV_ADMIN, GOV_AGENT_A, GOV_MANAGER, GOV_ORG, GOV_VIEWER, countAs, seedGov, sql } from "./gov-helpers";

const TITULAR = "98040000-0000-4000-8000-000000000001";
const id = (n: number) => `98040000-1111-4000-8000-${String(n).padStart(12, "0")}`;
const entrega = (n: number, provider: string, corpo: string, status: string, erro: string | null = null) =>
  `('${id(n)}', '${GOV_ORG}', '${provider}', 'POST', '${corpo}', '${corpo}'::jsonb, '{}', '${status}', ${erro ? `'${erro}'` : "null"})`;
const linha = (n: number) =>
  sql(`select concat_ws('|', raw_body is null, payload_parsed is null, headers is null, archived_at is not null, esvaziar_ao_fechar)
         from public.webhook_events_log where id = '${id(n)}';`);
const ESVAZIADA = "t|t|t|t|t";
const INTACTA = "f|f|f|f|f";

beforeAll(() => {
  seedGov();
  sql(`
    set session_replication_role = replica;
    insert into public.contacts (id, organization_id, name, phone_number, email)
      values ('${TITULAR}', '${GOV_ORG}', 'Titular', '+5511987654321', 'titular@exemplo.test');
    insert into public.webhook_events_log
      (id, organization_id, provider, http_method, raw_body, payload_parsed, headers, status, error_message) values
      ${entrega(1, "meta_cloud", '{"from":"5511987654321","text":"do titular"}', "processed")},
      ${entrega(2, "meta_cloud", '{"from":"551187654321","text":"sem o nono digito"}', "processed")},
      ${entrega(3, "waha", '{"from":"5511987654321@c.us"}', "error", "contrato_violado: x")},
      ${entrega(4, "meta_cloud", '{"m":[{"from":"5511987654321"},{"from":"5521911112222"}]}', "received")},
      ${entrega(5, "meta_cloud", '{"from":"5521911112222","text":"outra pessoa"}', "processed")},
      ${entrega(6, "meta_cloud", '{"from":"155119876543219"}', "processed")},
      ${entrega(7, "generic", '{"email":"Titular@Exemplo.test"}', "processed")},
      ${entrega(8, "generic", '{"telefone":"+55 (11) 98765-4321"}', "processed")},
      ${entrega(9, "generic", '{"telefone":"55 11 8765.4321"}', "processed")},
      ${entrega(10, "generic", '{"ids":[55119,87654321]}', "processed")},
      ${entrega(11, "meta_cloud", '{"from":"5511987654321"}', "error")},
      ${entrega(12, "generic", '{"telefone":"+55 (11) 3333-4444"}', "processed")};
  `);
});

const CONTAR = `select count(*) from public.webhook_events_log where organization_id = '${GOV_ORG}';`;

describe("quem lê o corpo em bruto", () => {
  it.each([["viewer", GOV_VIEWER], ["agent", GOV_AGENT_A], ["manager", GOV_MANAGER]])("%s lê 0", (_p, usuario) => {
    expect(countAs(usuario, CONTAR)).toBe(0);
  });

  it("admin lê", () => {
    expect(countAs(GOV_ADMIN, CONTAR)).toBeGreaterThanOrEqual(7);
  });
});

describe("o pedido de apagamento alcança o corpo em bruto", () => {
  beforeAll(() => {
    // The same write the product's erasure does (`contacts_anonymized_locked` refuses the bit alone).
    sql(`update public.contacts set is_anonymized = true, anonymized_at = now(), phone_number = null, email = null
          where id = '${TITULAR}';`);
  });

  it.each([1, 2, 3, 7, 8, 9, 11])("esvazia a entrega %i do titular", (n) => {
    expect(linha(n)).toBe(ESVAZIADA);
  });

  it.each([5, 6, 10, 12])("não toca na entrega %i, de outra pessoa", (n) => {
    expect(linha(n)).toBe(INTACTA);
  });

  it("a entrega ainda por processar fica marcada e esvazia-se quando fecha", () => {
    expect(linha(4)).toBe("f|f|f|f|t");
    sql(`update public.webhook_events_log set status = 'processed' where id = '${id(4)}';`);
    expect(linha(4)).toBe(ESVAZIADA);
  });
});

describe("apagar o contacto, sem o anonimizar antes, também alcança o corpo em bruto", () => {
  const APAGADO = "98040000-0000-4000-8000-000000000002";
  const DUPLICADO = "98040000-0000-4000-8000-000000000003";
  const FICA = "98040000-0000-4000-8000-000000000004";
  beforeAll(() => {
    sql(`
      insert into public.contacts (id, organization_id, name, phone_number) values
        ('${APAGADO}', '${GOV_ORG}', 'Apagado', '+5511977776666'),
        ('${FICA}', '${GOV_ORG}', 'Fica', '+5511955554444');
      set session_replication_role = replica;
      insert into public.contacts (id, organization_id, name, phone_number)
        values ('${DUPLICADO}', '${GOV_ORG}', 'Duplicado', '+551155554444');
      insert into public.webhook_events_log
        (id, organization_id, provider, http_method, raw_body, payload_parsed, headers, status, error_message) values
        ${entrega(20, "meta_cloud", '{"from":"5511977776666"}', "processed")},
        ${entrega(21, "meta_cloud", '{"from":"5511955554444"}', "processed")};
      set session_replication_role = origin;
      delete from public.contacts where id in ('${APAGADO}', '${DUPLICADO}');
    `);
  });

  it("o contacto sai e a entrega dele fica vazia", () => {
    expect(sql(`select count(*) from public.contacts where id in ('${APAGADO}', '${DUPLICADO}');`).trim()).toBe("0");
    expect(linha(20)).toBe(ESVAZIADA);
  });

  it("não esvazia se outro contacto da empresa tem o mesmo número", () => {
    expect(linha(21)).toBe(INTACTA);
  });
});
