import { execFileSync } from "node:child_process";

import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * Erasing one person must not read everybody else's rows. Counts the rows read, not the
 * seconds: a busy machine changes nothing here.
 */
const O = "ee000000-0000-4000-8000-000000000001";
const CANAL = "ee000000-0000-4000-8000-0000000000d1";
const PESSOAS = 3000;
const id = (serie: string, n: number) => `ee${serie}0000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Rows of a table read by `acao`, in a transaction that is then undone. */
const lidas = (tabela: string, acao: string) =>
  Number(
    sql(`begin;
      ${acao}
      select 'lidas ' || (seq_tup_read + coalesce(idx_tup_fetch, 0)) from pg_stat_xact_user_tables
       where relid = 'public.${tabela}'::regclass;
      rollback;`).match(/lidas (\d+)/)?.[1],
  );

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name) values ('${O}','ee','EE','EE');
    insert into public.channel_sessions (id, organization_id, webhook_secret_encrypted, waha_session_name) values ('${CANAL}','${O}','x','ee');
    set session_replication_role = replica;
    insert into public.contacts (id, organization_id, name, display_name)
      select ('ee100000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '${O}', 'P'||g, 'P'||g from generate_series(1,${PESSOAS}) g;
    insert into public.conversations (id, organization_id, contact_id, channel_session_id)
      select ('ee200000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '${O}', ('ee100000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '${CANAL}'
        from generate_series(1,${PESSOAS}) g;
    -- the same greeting to everybody, and one text only the first person was sent
    insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, sent_via, body)
      select '${O}', ('ee200000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid, '${CANAL}', ('ee100000-0000-4000-8000-'||lpad(g::text,12,'0'))::uuid,
             'text', 'outbound', 'ai', t from generate_series(1,${PESSOAS}) g, unnest(array['Bom dia, como posso ajudar?', case when g = 1 then 'So para P1' end]) t
       where t is not null;
    insert into public.outbound_copies (organization_id, channel_session_id, normalized_text, normalized_hash)
      select '${O}', '${CANAL}', lower(body), public.fn_lgpd_resumo_da_copia(body) from public.messages where organization_id = '${O}';
    set session_replication_role = origin;
    analyze public.contacts; analyze public.conversations; analyze public.messages; analyze public.outbound_copies;`);
});

describe("a greeting sent to everybody", () => {
  const casos = [
    ["deleting the messages", `delete from public.messages where conversation_id = '${id("20", 1)}';`],
    ["anonymising", `select public.fn_lgpd_apagar_copias_enviadas('${O}', '${id("10", 1)}');`],
  ] as const;

  it.each(casos)("%s of one person reads only a few rows", (_nome, acao) => {
    expect(lidas("messages", acao)).toBeLessThan(50);
    expect(lidas("outbound_copies", acao)).toBeLessThan(50);
  });

  // With the text next to the fingerprint the plan is still good here, and only turns to the trigram
  // index, and to minutes, with a million messages. So this one reads the definition.
  it.each(["fn_lgpd_mensagens_apagadas", "fn_lgpd_apagar_copias_enviadas"])("%s asks by the fingerprint alone", (funcao) => {
    const corpo = sql(`select prosrc from pg_proc where oid = 'public.${funcao}'::regproc`);
    expect(corpo).toMatch(/fn_lgpd_resumo_da_copia\(o\.body\) = t\.resumo/);
    expect(corpo).not.toMatch(/\.body\s*(=|is not distinct from)\s*\w+\.body/i);
  });

  it.each(casos)("%s keeps the copy others were sent, and removes the one only this person was", (_nome, acao) => {
    const restam = sql(`begin; ${acao}
      select 'restam ' || count(*) filter (where normalized_text like 'bom dia%') || ' ' || count(*) filter (where normalized_text = 'so para p1')
        from public.outbound_copies where organization_id = '${O}'; rollback;`);
    expect(restam).toContain(`restam ${PESSOAS} 0`);
  });
});

describe("foreign keys that point at a record, a conversation or a message", () => {
  // Some of the tables are created after the migration's block in the baseline.
  it.each(["TEST_DB_TEMPLATE_UMA_APLICACAO", "TEST_DB_TEMPLATE"])("all have an index that starts with them (%s)", (molde) => {
    const banco = `inv_chaves_${molde.length}`;
    sql(`drop database if exists ${banco} with (force);`);
    sql(`create database ${banco} template ${process.env[molde]!};`);
    try {
      const semIndice = execFileSync(
        "docker",
        [
          "exec", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", banco, "-v", "ON_ERROR_STOP=1", "-tA", "-c",
          `select k.conrelid::regclass || '.' || a.attname
             from pg_constraint k
             cross join lateral unnest(k.conkey, k.confkey) u(col, alvo)
             join pg_attribute f on f.attrelid = k.confrelid and f.attnum = u.alvo and f.attname = 'id'
             join pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.col
            where k.contype = 'f' and k.confrelid in ('public.contacts'::regclass, 'public.conversations'::regclass, 'public.messages'::regclass)
              and not exists (select 1 from pg_index i where i.indrelid = k.conrelid and i.indisvalid and i.indkey[0] = a.attnum
                                and (i.indpred is null or pg_get_expr(i.indpred, i.indrelid) = format('(%s IS NOT NULL)', a.attname)))
            order by 1`,
        ],
        { encoding: "utf8" },
      );
      expect(semIndice.trim().split("\n").filter(Boolean)).toEqual([]);
    } finally {
      sql(`drop database if exists ${banco} with (force);`);
    }
  });
});
