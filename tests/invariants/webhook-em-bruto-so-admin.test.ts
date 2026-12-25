/**
 * 9804, 9794 — THE RAW WEBHOOK ARCHIVE IS READ BY THE SERVER ONLY, AND ERASURE REACHES IT.
 *
 * The record's triggers only write down the numbers and addresses (one short write per record: an import undo of 2000
 * rows must finish); the retention cron empties the bodies afterwards, in one pass, in parts.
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

// The part the `webhook-log-retention` cron runs, until nothing is left.
const passar = (lote = 2) => {
  for (let i = 0; i < 50; i++) {
    if (!/"resta": true/.test(sql(`select public.fn_lgpd_esvaziar_arquivo_passo(3000, ${lote});`))) return;
  }
  throw new Error("a passagem não acabou");
};
const POR_APAGAR = `select count(*) from public.lgpd_arquivo_a_esvaziar where organization_id = '${GOV_ORG}';`;

const CONTAR = `select count(*) from public.webhook_events_log where organization_id = '${GOV_ORG}';`;

// Another company holding a delivery with the erased person's number: the pass of one company never reaches it.
const OUTRA_ORG = "98040000-0000-4000-8000-00000000000e";
beforeAll(() => {
  sql(`set session_replication_role = replica;
    insert into public.organizations (id, slug, legal_name, display_name) values ('${OUTRA_ORG}', 'outra-9804', 'Outra', 'Outra');
    insert into public.webhook_events_log
      (id, organization_id, provider, http_method, raw_body, payload_parsed, headers, status, error_message) values
      ${entrega(13, "meta_cloud", '{"from":"5511987654321"}', "processed").replace(GOV_ORG, OUTRA_ORG)};`);
});

// 9790 went further than our 9804: no session reads it, the administrator's included. The server shows what each screen needs.
describe("quem lê o corpo em bruto", () => {
  it.each([["viewer", GOV_VIEWER], ["agent", GOV_AGENT_A], ["manager", GOV_MANAGER], ["admin", GOV_ADMIN]])("%s não lê pela sessão", (_p, usuario) => {
    expect(() => countAs(usuario, CONTAR)).toThrow(/permission denied/);
  });

  // A grant on one column survives the refusal of the whole table.
  it.each(["raw_body", "payload_parsed", "headers"])("no session role has the column %s; the server has", (coluna) => {
    expect(sql(`select string_agg(has_column_privilege(p, 'public.webhook_events_log', '${coluna}', 'select')::text, '|' order by o)
      from unnest(array['anon', 'authenticated', 'service_role']) with ordinality as r(p, o);`).trim()).toBe("false|false|true");
  });

  it("o servidor lê", () => {
    expect(Number(sql(`begin; set local role service_role; select 'n=' || count(*) from public.webhook_events_log where organization_id = '${GOV_ORG}'; rollback;`).match(/n=(\d+)/)![1])).toBeGreaterThanOrEqual(7);
  });
});

describe("o pedido de apagamento alcança o corpo em bruto", () => {
  beforeAll(() => {
    // The same write the product's erasure does (`contacts_anonymized_locked` refuses the bit alone).
    sql(`update public.contacts set is_anonymized = true, anonymized_at = now(), phone_number = null, email = null
          where id = '${TITULAR}';`);
  });

  it("o gatilho só guarda o que procurar; os corpos ficam até à passagem", () => {
    expect(sql(POR_APAGAR).trim()).toBe("1");
    expect(linha(1)).toBe(INTACTA);
    passar();
    expect(sql(POR_APAGAR).trim()).toBe("0");
  });

  it.each([1, 2, 3, 7, 8, 9, 11])("esvazia a entrega %i do titular", (n) => {
    expect(linha(n)).toBe(ESVAZIADA);
  });

  it.each([5, 6, 10, 12])("não toca na entrega %i, de outra pessoa", (n) => {
    expect(linha(n)).toBe(INTACTA);
  });

  it("não toca na entrega de outra empresa com o mesmo número", () => {
    expect(linha(13)).toBe(INTACTA);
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
        ('${FICA}', '${GOV_ORG}', 'Fica', '+5511988885555');
      set session_replication_role = replica;
      insert into public.contacts (id, organization_id, name, phone_number)
        -- The same number without the ninth digit, as older records hold it.
        values ('${DUPLICADO}', '${GOV_ORG}', 'Duplicado', '+551188885555');
      insert into public.webhook_events_log
        (id, organization_id, provider, http_method, raw_body, payload_parsed, headers, status, error_message) values
        ${entrega(20, "meta_cloud", '{"from":"5511977776666"}', "processed")},
        ${entrega(21, "meta_cloud", '{"from":"5511988885555"}', "processed")};
      set session_replication_role = origin;
      delete from public.contacts where id in ('${APAGADO}', '${DUPLICADO}');
    `);
    passar();
  });

  it("o contacto sai e a entrega dele fica vazia", () => {
    expect(sql(`select count(*) from public.contacts where id in ('${APAGADO}', '${DUPLICADO}');`).trim()).toBe("0");
    expect(linha(20)).toBe(ESVAZIADA);
  });

  it("não esvazia se outro contacto da empresa tem o mesmo número", () => {
    expect(linha(21)).toBe(INTACTA);
  });
});

describe("número escrito sem o indicativo do país da empresa", () => {
  const PT = "98040000-0000-4000-8000-000000000005";
  const ORG_PT = "98040000-0000-4000-8000-00000000000f";
  const linhaPt = (n: number) => linha(n);
  const corpo = (n: number, texto: string) => entrega(n, "generic", texto, "processed").replace(GOV_ORG, ORG_PT);
  beforeAll(() => {
    sql(`
      set session_replication_role = replica;
      insert into public.organizations (id, slug, legal_name, display_name, country)
        values ('${ORG_PT}', 'pt-9804', 'PT', 'PT', 'PT');
      insert into public.contacts (id, organization_id, name, phone_number)
        values ('${PT}', '${ORG_PT}', 'PT', '+351920000001');
      insert into public.webhook_events_log
        (id, organization_id, provider, http_method, raw_body, payload_parsed, headers, status, error_message) values
        ${corpo(30, '{"telefone":"92 000 0001"}')},
        ${corpo(31, '{"telefone":"920000001"}')},
        ${corpo(32, '{"telefone":"+44 920000001"}')},
        ${corpo(33, '{"telefone":"1920000001"}')};
      set session_replication_role = origin;
      delete from public.contacts where id = '${PT}';
    `);
    passar();
  });

  it.each([30, 31])("esvazia a entrega %i, sem indicativo", (n) => {
    expect(linhaPt(n)).toBe(ESVAZIADA);
  });

  it.each([32, 33])("não toca na entrega %i: outro indicativo ou outro número", (n) => {
    expect(linhaPt(n)).toBe(INTACTA);
  });

  it("apagar a empresa leva os corpos em bruto dela", () => {
    sql(`delete from public.organizations where id = '${ORG_PT}';`);
    expect(sql(`select count(*) from public.webhook_events_log where organization_id = '${ORG_PT}';`).trim()).toBe("0");
  });
});

describe("apagar muitas fichas de uma vez não percorre os corpos", () => {
  it("2000 fichas saem dentro do limite de um pedido (8 s), com 20 mil corpos na empresa", () => {
    sql(`
      set session_replication_role = replica;
      insert into public.contacts (organization_id, name, phone_number)
        select '${GOV_ORG}', 'Lote 9804', '+55119' || lpad(g::text, 8, '0') from generate_series(1, 2000) g;
      insert into public.webhook_events_log (organization_id, provider, http_method, raw_body, status)
        select '${GOV_ORG}', 'generic', 'POST', '{"from":"55119' || lpad(g::text, 8, '0') || '"}', 'processed'
          from generate_series(1, 20000) g;
    `);
    sql(`set statement_timeout = '8s';
         delete from public.contacts where organization_id = '${GOV_ORG}' and name = 'Lote 9804';`);
    expect(sql(POR_APAGAR).trim()).toBe("2000");
    for (let i = 0; i < 50 && /"resta": true/.test(sql(`select public.fn_lgpd_esvaziar_arquivo_passo(3000, 5000);`)); i++);
    // The 2000 deleted numbers are gone from the archive; the other 18 000 are still there.
    expect(sql(`select count(*) from public.webhook_events_log w join generate_series(1, 2000) g
                    on w.raw_body = '{"from":"55119' || lpad(g::text, 8, '0') || '"}'
                 where w.organization_id = '${GOV_ORG}';`).trim()).toBe("0");
    expect(sql(`select count(*) from public.webhook_events_log
                 where organization_id = '${GOV_ORG}' and raw_body ~ '"55119000[0-9]{5}"';`).trim()).toBe("18000");
  }, 120_000);
});

describe("a ficha fundida também segura o número", () => {
  const APAGADA = "98040000-0000-4000-8000-000000000006";
  const FUNDIDA = "98040000-0000-4000-8000-000000000007";
  const ALVO = "98040000-0000-4000-8000-000000000008";
  beforeAll(() => {
    sql(`
      insert into public.contacts (id, organization_id, name, phone_number) values
        ('${APAGADA}', '${GOV_ORG}', 'Apagada', '+5511966665555'),
        ('${ALVO}', '${GOV_ORG}', 'Alvo', '+5511933332222');
      set session_replication_role = replica;
      -- Merged into another record, holding the same number without the ninth digit.
      insert into public.contacts (id, organization_id, name, phone_number, is_merged_into)
        values ('${FUNDIDA}', '${GOV_ORG}', 'Fundida', '+551166665555', '${ALVO}');
      insert into public.webhook_events_log
        (id, organization_id, provider, http_method, raw_body, payload_parsed, headers, status, error_message)
        values ${entrega(40, "meta_cloud", '{"from":"5511966665555"}', "processed")};
      set session_replication_role = origin;
      delete from public.contacts where id = '${APAGADA}';
    `);
    // The test above leaves 18 000 bodies in this company: two at a time is over a minute on a slow runner.
    passar(5000);
  });

  it("o corpo fica", () => {
    expect(linha(40)).toBe(INTACTA);
  });
});

describe("o trabalho de uma passagem não cresce com as fichas da empresa", () => {
  it("com 3000 fichas e um número na fila, lê menos de 50 linhas de `contacts`", () => {
    // Work done, not the clock: rows of `contacts` read by the call, inside a transaction that is rolled back.
    const LIDAS = `select coalesce(sum(coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0)), 0)
                     from pg_stat_xact_user_tables where relname = 'contacts'`;
    const saida = sql(`
      begin;
      set local session_replication_role = replica;
      insert into public.contacts (organization_id, name, phone_number)
        select '${GOV_ORG}', 'Volume 9804', '+55219' || lpad(g::text, 8, '0') from generate_series(1, 3000) g;
      set local session_replication_role = origin;
      analyze public.contacts;
      insert into public.lgpd_arquivo_a_esvaziar (organization_id, telefone, so_sem_outra_ficha)
        values ('${GOV_ORG}', '+5511922221111', true);
      select 'A=' || (${LIDAS});
      select public.fn_lgpd_esvaziar_arquivo_passo(3000);
      select 'D=' || (${LIDAS});
      rollback;
    `);
    const [antes, depois] = [/A=(\d+)/, /D=(\d+)/].map((r) => Number(r.exec(saida)?.[1]));
    expect(depois! - antes!).toBeLessThan(50);
  });
});
