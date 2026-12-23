/**
 * Deleting a row looks its id up in every table that points at it. Without an index that starts with that column the
 * whole table is read once per deleted row: a company of 500 contacts took minutes to go (migration 9815).
 */
import { describe, expect, it } from "vitest";

import { RAIZES_DO_APAGAMENTO } from "@/lib/settings/apagar-dados-operacionais";

import { sql } from "./gov-helpers";

/** What goes by the thousand: the roots of «clear data», and what hangs from a company in the same number. */
const RAIZES = [...RAIZES_DO_APAGAMENTO.map((r) => r.tabela), "event_log", "job_queue", "channel_sessions", "ai_agents", "crm_stages", "crm_pipelines"];

describe("the keys that point at what is deleted", () => {
  it("all have an index that starts with them", () => {
    expect(sql(`
      select k.conrelid::regclass || '.' || a.attname from pg_constraint k
        join lateral unnest(k.conkey, k.confkey) u(col, fcol) on true
        join pg_attribute fa on fa.attrelid = k.confrelid and fa.attnum = u.fcol and fa.attname = 'id'
        join pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.col
       where k.contype = 'f' and k.confrelid = any ('{${RAIZES.map((r) => `public.${r}`).join(",")}}'::regclass[])
         and not exists (select 1 from pg_index i where i.indrelid = k.conrelid and i.indisvalid and i.indkey[0] = a.attnum
                            and (i.indpred is null or pg_get_expr(i.indpred, i.indrelid) = format('(%s IS NOT NULL)', a.attname)))
       order by 1`)).toBe("");
  });

  it("have it once: no index created for them repeats another", () => {
    expect(sql(`
      select a.indexrelid::regclass || ' = ' || b.indexrelid::regclass from pg_index a
        join pg_index b on b.indrelid = a.indrelid and b.indexrelid <> a.indexrelid and b.indkey[0] = a.indkey[0] and b.indisvalid
         and (b.indpred is null or pg_get_expr(b.indpred, b.indrelid) = pg_get_expr(a.indpred, a.indrelid))
       where a.indexrelid::regclass::text like '%\\_fk\\_idx' order by 1`)).toBe("");
  });

  it("the end of a batch of messages is found without reading the table", () => {
    expect(sql(`set enable_seqscan = off; explain (costs off) select id from messages where organization_id = gen_random_uuid() order by id offset 1999 limit 1`))
      .toContain("messages_org_id_idx");
  });
});
