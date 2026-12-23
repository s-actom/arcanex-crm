import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { GOV_ORG, seedGov, sql } from "./gov-helpers";

/** Records merged before 9805 are put right once, and a later manual unblock stays. */
const migration = readFileSync(
  "supabase/migrations/20261223090200_9807_refusals_of_already_merged_records.sql",
  "utf8",
);
const stays = "55555555-9807-4000-8000-00000000000a";
const gone = "55555555-9807-4000-8000-00000000000b";
const state = () =>
  JSON.parse(
    sql(`select json_build_object('blocked', is_blocked, 'human', force_human,
      'marketing', consent->'marketing'->'granted', 'profiling', consent->'profiling'->'granted',
      'ai', consent->'automated_service'->'granted') from public.contacts where id = '${stays}';`),
  ) as unknown;

describe("backfill of records already merged", () => {
  it("applies block and refusals once, without deleting the absorbed record", () => {
    seedGov();
    sql(`
      delete from public.platform_config where chave = 'BACKFILL_9807_MERGED_CONTACTS';
      insert into public.contacts (id, organization_id, name, consent)
        values ('${stays}', '${GOV_ORG}', 'Stays', '{"marketing":{"granted":true}}');
      insert into public.contacts (id, organization_id, name, is_blocked, blocked_reason, blocked_at, consent, is_merged_into)
        values ('${gone}', '${GOV_ORG}', 'Gone', true, 'opt_out', now(),
          '{"profiling":{"granted":false},"automated_service":{"granted":false}}', '${stays}');
    `);
    sql(migration);
    const expected = { blocked: true, human: true, marketing: true, profiling: false, ai: false };
    expect(state()).toEqual(expected);
    expect(sql(`select count(*) from public.contacts where id = '${gone}';`).trim()).toBe("1");

    sql(`update public.contacts set is_blocked = false where id = '${stays}';`);
    sql(migration);
    expect(state()).toMatchObject({ blocked: false });
  });
});

describe("backfill and a person's unblock", () => {
  it("does not block again who a person unblocked after the merge", () => {
    const unblocked = "55555555-9807-4000-8000-00000000000c";
    const absorbed = "55555555-9807-4000-8000-00000000000d";
    sql(`
      delete from public.platform_config where chave = 'BACKFILL_9807_MERGED_CONTACTS';
      insert into public.contacts (id, organization_id, name) values ('${unblocked}', '${GOV_ORG}', 'Freed');
      insert into public.contacts (id, organization_id, name, is_blocked, blocked_reason, blocked_at, is_merged_into, merged_at)
        values ('${absorbed}', '${GOV_ORG}', 'Old', true, 'opt_out', now() - interval '3 days', '${unblocked}', now() - interval '2 days');
      insert into public.api_audit_log (organization_id, action, resource_type, resource_id, created_at)
        values ('${GOV_ORG}', 'contact.unblocked', 'contact', '${unblocked}', now() - interval '1 day');
    `);
    sql(migration);
    expect(sql(`select is_blocked from public.contacts where id = '${unblocked}';`).trim()).toBe("f");
  });
});
