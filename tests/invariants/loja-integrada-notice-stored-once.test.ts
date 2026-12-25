/**
 * 9855 against a real Postgres: the same Loja Integrada notice is stored once, a change of the
 * same order is another notice, and the ids stored before the hash are left alone.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { idDoAviso } from "@/lib/loja-integrada/config";
import { sql } from "./gov-helpers";

let org = "";
const notice = (externalId: string, owner = org) =>
  `insert into public.webhook_events_log (organization_id, provider, event_type, external_id, raw_body, status)
   values ('${owner}', 'loja_integrada', 'pedido', '${externalId}', '{}', 'received');`;
const newOrg = () => {
  const id = randomUUID();
  sql(`insert into public.organizations (id, slug, legal_name, display_name)
       values ('${id}', 'li-${id.slice(0, 8)}', 'LI', 'LI');`);
  return id;
};
const paid = idDoAviso("pedido", "loja", "10", '{"situacao":"pago"}');
const sent = idDoAviso("pedido", "loja", "10", '{"situacao":"enviado"}');

beforeEach(() => {
  org = newOrg();
});

describe("the same store notice is stored once", () => {
  it("refuses the resend, and takes the next change and the other organization", () => {
    sql(notice(paid));
    expect(() => sql(notice(paid))).toThrow(/uniq_webhook_events_log_loja_integrada/);
    sql(notice(sent));
    sql(notice(paid, newOrg()));
    expect(sql(`select count(*) from public.webhook_events_log where organization_id = '${org}';`).trim()).toBe("2");
  });

  it("leaves the notices stored before it, and settles repeats that arrived before the index", () => {
    const file = readdirSync("supabase/migrations").find((name) => name.includes("_9855_"))!;
    const migration = readFileSync(`supabase/migrations/${file}`, "utf8");
    // Rolled back: the other files share this database.
    const ids = sql(`begin;
      drop index public.uniq_webhook_events_log_loja_integrada;
      ${notice("pedido:loja:10")} ${notice("pedido:loja:10")} ${notice(paid)} ${notice(paid)}
      ${migration}
      select string_agg(split_part(external_id, ':dup:', 1) || (external_id like '%:dup:%')::text, ' ' order by external_id)
        from public.webhook_events_log where organization_id = '${org}';
      rollback;`);
    expect(ids).toContain(`pedido:loja:10false pedido:loja:10false ${paid}false ${paid}true`);
  });
});
