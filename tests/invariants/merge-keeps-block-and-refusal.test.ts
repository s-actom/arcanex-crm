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

describe("fn_mesclar_contatos keeps every refusal", () => {
  function consentAfter(seed: number, staysConsent: string, ...absorbed: string[]) {
    const id = (n: number) => `55555555-9805-4000-8000-000${seed}0000000${n}`;
    [staysConsent, ...absorbed].forEach((consent, n) =>
      sql(`insert into public.contacts (id, organization_id, name, consent)
        values ('${id(n)}', '${GOV_ORG}', 'N${n}', '${consent}');`),
    );
    const goes = absorbed.map((_, n) => `'${id(n + 1)}'`).join(",");
    sql(`select public.fn_mesclar_contatos('${GOV_ORG}', '${id(0)}', array[${goes}]::uuid[]);`);
    return JSON.parse(sql(`select consent from public.contacts where id = '${id(0)}';`)) as Record<
      string,
      { granted?: boolean }
    >;
  }

  it("a refusal without a date", () => {
    seedGov();
    expect(consentAfter(3, granted, '{"marketing":{"granted":false}}').marketing?.granted).toBe(false);
  });

  it("other purposes, without touching what was granted", () => {
    seedGov();
    const consent = consentAfter(4, granted, '{"profiling":{"granted":false}}');
    expect(consent.profiling?.granted).toBe(false);
    expect(consent.marketing?.granted).toBe(true);
  });

  it("three records, each refusing something else", () => {
    seedGov();
    const consent = consentAfter(5, granted, '{"profiling":{"granted":false}}', refused, granted);
    expect([consent.marketing?.granted, consent.profiling?.granted]).toEqual([false, false]);
  });
});
