/**
 * Every reference between two tables that carry `organization_id` only accepts a row of the same
 * organization when a signed-in person writes it. The list comes from the catalog, so a new foreign
 * key is covered the day it is created, and the optional modules are measured installed as well.
 *
 * What the session cannot write at all (server-only tables) passes by measurement: both attempts
 * are refused. A link whose own row cannot be built here is named in GUARDED_ELSEWHERE with the reason.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const PROBE = readFileSync(join(process.cwd(), "tests/invariants/organization-links.sql"), "utf8");

const INSTALL_MODULES = `do $$ declare f text; begin
  for f in select proname from pg_proc where pronamespace = 'public'::regnamespace and proname ~ '_provisionar$' order by 1 loop
    execute format('select public.%I()', f);
  end loop;
  perform public.fn_aplicar_vinculos_da_organizacao();
end $$;`;

/** Links the probe cannot write even with a row of the same organization, each with what guards it instead. */
const GUARDED_ELSEWHERE: Record<string, string> = {
  "calendar_appointments.conversation_id": "the appointment trigger requires a conversation of the same contact and organization",
  "calendar_appointments.google_connection_id": "the table clears it when a person writes it; only the calendar sync sets it",
  "calendar_appointments.outcome_api_token_id": "the table clears it when a person writes it",
  "calendar_appointments.outcome_message_id": "the table clears it when a person writes it",
  "calendar_appointments.service_occurrence_id": "composite key with the organization; only the booking function sets it",
  "crm_lead_activities.actor_agent_id": "needs a complete deal: organization-scoped-links.test.ts",
  "crm_lead_activities.contact_id": "needs a complete deal: organization-scoped-links.test.ts",
};

/** Links whose own table refuses before the write, with the answer the app reads. Exact, and the same for both ids. */
const ANSWERED_BY_THE_TABLE: Record<string, string> = {
  "crm_leads.contact_id": "PT404 Contato não encontrado.",
};

interface Attempt {
  link: string;
  via: string;
  own: string;
  foreign: string;
  missing: string;
}

/** Links the session may write without the rule in front of every other rule of the table. */
const UNCOVERED = `
  select 'U|' || s.relname || '.' || a.attname
    from pg_constraint k
    cross join lateral unnest(k.conkey, k.confkey) x(c, fc)
    join pg_class s on s.oid = k.conrelid and s.relkind in ('r', 'p') and s.relnamespace = 'public'::regnamespace
    join pg_attribute a on a.attrelid = s.oid and a.attnum = x.c and a.attname <> 'organization_id'
    join pg_attribute f on f.attrelid = k.confrelid and f.attnum = x.fc and f.attname = 'id'
   where k.contype = 'f'
     and exists (select 1 from pg_attribute o where o.attrelid = s.oid and o.attname = 'organization_id' and not o.attisdropped)
     and exists (select 1 from pg_attribute o where o.attrelid = k.confrelid and o.attname = 'organization_id' and not o.attisdropped)
     and (has_any_column_privilege('authenticated', s.oid, 'insert') or has_any_column_privilege('authenticated', s.oid, 'update'))
     and not exists (select 1 from pg_trigger t
                      where t.tgrelid = s.oid and t.tgname = '0_vinculos_da_organizacao_antes' and t.tgenabled = 'O'
                        and position(convert_to(a.attname, 'UTF8') || '\\x00'::bytea || convert_to(k.confrelid::regclass::text, 'UTF8') || '\\x00'::bytea in t.tgargs) > 0
                        and not exists (select 1 from pg_trigger o where o.tgrelid = s.oid and not o.tgisinternal
                                         and o.tgtype & 2 = 2 and o.tgname < t.tgname))
   order by 1;`;

function probe(withModules: boolean): { attempts: Attempt[]; uncovered: string[] } {
  const out = sql(`begin; ${withModules ? INSTALL_MODULES : ""} ${PROBE}
    select 'R|' || concat_ws('|', tbl || '.' || col, via, own, foreign_id, missing) from outcome order by 1;
    ${UNCOVERED} rollback;`).split("\n");
  const attempts = out
    .filter((l) => l.startsWith("R|"))
    .map((l) => {
      const [, link = "", via = "", own = "", foreign = "", missing = ""] = l.split("|");
      return { link, via, own, foreign, missing };
    });
  return { attempts, uncovered: out.filter((l) => l.startsWith("U|")) };
}

describe.each([
  ["core tables", false, 320, 119, 119],
  ["core and every optional module", true, 365, 131, 128],
] as const)("organization links: %s", (_name, withModules, atLeast, ownInserts, ownUpdates) => {
  const { attempts, uncovered } = probe(withModules);
  const links = new Set(attempts.map((a) => a.link));

  it("measures every link of the catalog", () => {
    expect(links.size).toBeGreaterThanOrEqual(atLeast);
    expect(attempts.filter((a) => a.via === "setup")).toEqual([]);
  });

  it("refuses a row of another organization exactly like an id that does not exist", () => {
    // 23503 is the refusal of the link and 42501 the one of the table; any other error would mean that the
    // probe row, and not the rule, stopped the write. "no row" is an update the policy does not reach.
    const refused = (r: string) => r === "no row" || /^(23503|42501) /.test(r);
    const wrong = attempts.filter(
      (a) =>
        a.foreign !== a.missing ||
        !(a.link in ANSWERED_BY_THE_TABLE
          ? a.foreign === ANSWERED_BY_THE_TABLE[a.link]
          : refused(a.foreign) || (a.foreign === "not stored" && a.link in GUARDED_ELSEWHERE)),
    );
    expect(wrong.map((a) => `${a.link} (${a.via}): ${a.foreign} / ${a.missing}`)).toEqual([]);
  });

  it("has the rule before every other rule of the table, for each link the session may write", () => {
    expect(uncovered).toEqual(Object.keys(ANSWERED_BY_THE_TABLE).map((link) => `U|${link}`));
    const off = sql(`begin; alter table public.messages disable trigger "0_vinculos_da_organizacao_antes"; ${UNCOVERED} rollback;`);
    expect(off.split("\n")).toContain("U|messages.contact_id");
    // Applying the rule again turns it back on.
    const again = sql(`begin; alter table public.messages disable trigger "0_vinculos_da_organizacao_antes";
      select public.fn_aplicar_vinculos_da_organizacao(); ${UNCOVERED} rollback;`);
    expect(again.split("\n")).not.toContain("U|messages.contact_id");
  });

  it("keeps accepting a row of the same organization wherever the session may write", () => {
    const writable = attempts.filter((a) => a.own !== "no row" && !a.own.startsWith("42501"));
    const blocked = new Set(writable.filter((a) => a.own !== "ok").map((a) => a.link));
    // Exact on purpose: a link that becomes writable leaves the list.
    expect([...blocked].sort()).toEqual(Object.keys(GUARDED_ELSEWHERE).sort());
    // Measured: a link that stops accepting its own rows lowers one of these.
    const accepted = (via: string) => writable.filter((a) => a.own === "ok" && a.via === via).length;
    expect(accepted("insert")).toBeGreaterThanOrEqual(ownInserts);
    expect(accepted("update")).toBeGreaterThanOrEqual(ownUpdates);
  });
});
