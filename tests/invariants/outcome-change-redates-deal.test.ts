/** A deal won after being lost is dated at the win and keeps no loss leftovers. */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const MIGRATION = "supabase/migrations/20261223090200_9812_outcome_change_redates_the_deal.sql";
const ORG = "eeee9812-0000-4000-8000-000000000001";
const PIPE = "eeee9812-0000-4000-8000-000000000002";
const stage = (n: number) => `eeee9812-0000-4000-8000-00000000001${n}`;
const lead = (n: number) => `eeee9812-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
const [OPEN, WON, LOST] = [stage(1), stage(2), stage(3)];

const move = (n: number, to: string, extra = "") =>
  sql(`update public.crm_leads set stage_id='${to}'${extra} where id='${lead(n)}';`);
const newLead = (n: number) =>
  sql(`insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title)
       values ('${lead(n)}','${ORG}','${PIPE}','${OPEN}','deal ${n}');`);
const read = (n: number) =>
  lastLine(
    sql(`select status||'|'||(closed_at > now() - interval '1 day')||'|'||coalesce(lost_reason,'-')||'|'||(lost_from_stage_id is not null)
           from public.crm_leads where id='${lead(n)}';`),
  );
const age = (n: number) => sql(`update public.crm_leads set closed_at = now() - interval '60 days' where id='${lead(n)}';`);

beforeAll(() => {
  sql(`insert into public.organizations (id, slug, legal_name, display_name) values ('${ORG}','nuc02','nuc02','nuc02');
       insert into public.crm_pipelines (id, organization_id, name, slug) values ('${PIPE}','${ORG}','P','p9812');
       insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position, is_won, is_lost) values
         ('${OPEN}','${ORG}','${PIPE}','Open','open',1,false,false),
         ('${WON}','${ORG}','${PIPE}','Won','won',2,true,false),
         ('${LOST}','${ORG}','${PIPE}','Lost','lost',3,false,true);`);
});

describe("outcome change", () => {
  it("lost then won is dated today, without loss reason or loss origin", () => {
    newLead(1);
    move(1, LOST, ", lost_reason='price'");
    age(1);
    move(1, WON);
    expect(read(1)).toBe("won|true|-|false");
  });

  it("won then lost is dated today too", () => {
    newLead(2);
    move(2, WON);
    age(2);
    move(2, LOST, ", lost_reason='price'");
    expect(read(2)).toBe("lost|true|price|true");
  });

  it("an explicit date from the writer is respected", () => {
    newLead(3);
    move(3, LOST, ", lost_reason='price'");
    move(3, WON, ", closed_at = now() - interval '10 days'");
    expect(read(3)).toBe("won|false|-|false");
  });

  it("repair: the recorded win dates the deal; without proof only the leftovers go", () => {
    newLead(4);
    newLead(5);
    sql(`update public.crm_leads set stage_id='${WON}' where id in ('${lead(4)}','${lead(5)}');
         update public.crm_leads set lost_reason='price', closed_at=now() - interval '60 days' where id in ('${lead(4)}','${lead(5)}');
         delete from public.event_log where organization_id='${ORG}' and payload->>'lead_id' in ('${lead(4)}','${lead(5)}');
         insert into public.event_log (organization_id, event_type, entity_kind, payload, status, created_at)
           select '${ORG}', t.kind, 'lead', jsonb_build_object('lead_id','${lead(4)}'), 'done', t.at
             from (values ('lead.lost', now() - interval '60 days'), ('lead.won', now())) t(kind, at);
         update public.crm_leads set closed_at = (select created_at from public.event_log
             where organization_id='${ORG}' and event_type='lead.lost' and payload->>'lead_id'='${lead(4)}') where id='${lead(4)}';`);
    sql(readFileSync(MIGRATION, "utf8"));
    expect(read(4)).toBe("won|true|-|false");
    expect(read(5)).toBe("won|false|-|false");
  });
});
