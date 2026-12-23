import { describe, expect, it } from "vitest";

import { GOV_ORG, seedGov, sql } from "./gov-helpers";

/** Merging two records of one person must never make them contactable again. */
const refused = '{"marketing":{"granted":false,"declined_at":"2026-12-01T10:00:00Z"}}';
const granted = '{"marketing":{"granted":true,"granted_at":"2026-12-02T10:00:00Z"}}';

function merge(seed: number, restrictedStays: boolean) {
  const stays = `55555555-9805-4000-8000-0000000${seed}a`;
  const goes = `55555555-9805-4000-8000-0000000${seed}b`;
  const [restricted, free] = restrictedStays ? [stays, goes] : [goes, stays];
  sql(`
    insert into public.contacts (id, organization_id, name, is_blocked, blocked_reason, blocked_at, consent)
      values ('${restricted}', '${GOV_ORG}', 'R', true, 'opt_out', '2026-12-01T10:00:00Z', '${refused}');
    insert into public.contacts (id, organization_id, name, consent)
      values ('${free}', '${GOV_ORG}', 'F', '${granted}');
  `);
  sql(`select public.fn_mesclar_contatos('${GOV_ORG}', '${stays}', array['${goes}']::uuid[]);`);
  return JSON.parse(
    sql(`select json_build_object('blocked', is_blocked, 'reason', blocked_reason,
      'granted', consent->'marketing'->'granted', 'declined', consent->'marketing'->>'declined_at')
      from public.contacts where id = '${stays}';`),
  ) as unknown;
}

describe("fn_mesclar_contatos keeps the most restrictive state", () => {
  const expected = { blocked: true, reason: "opt_out", granted: false, declined: "2026-12-01T10:00:00Z" };

  it("when the restricted record is absorbed", () => {
    seedGov();
    expect(merge(1001, false)).toEqual(expected);
  });

  it("when the restricted record is the one that stays", () => {
    seedGov();
    expect(merge(2002, true)).toEqual(expected);
  });
});
