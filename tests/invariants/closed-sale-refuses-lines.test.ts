/** A closed sale takes no new or removed lines from the API roles; an open one does. */
import { beforeAll, describe, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_ORG, lastLine, seedGov, sql } from "./gov-helpers";

const OPEN = "eeee9811-0000-4000-8000-000000000001";
const CLOSED = "eeee9811-0000-4000-8000-000000000002";

const insertLine = (saleId: string) =>
  `insert into public.sale_items (organization_id, sale_id, description, unit_price_cents, total_cents)
   values ('${GOV_ORG}','${saleId}','Late',100,100);`;
const asApi = (role: "authenticated" | "service_role", statement: string) =>
  sql(`set role ${role};
       select set_config('request.jwt.claims','{"sub":"${GOV_AGENT_A}","role":"${role}"}',false);
       ${statement}`);
const lines = (saleId: string) => lastLine(sql(`select count(*) from public.sale_items where sale_id='${saleId}';`));

beforeAll(() => {
  seedGov();
  sql(`select public.fn_financeiro_provisionar();
       insert into public.sales (id, organization_id, number) values ('${OPEN}','${GOV_ORG}',981101), ('${CLOSED}','${GOV_ORG}',981102);
       ${insertLine(CLOSED)}
       update public.sales set status='cancelled', cancelled_at=now() where id='${CLOSED}';`);
});

describe("closed sale", () => {
  it("accepts a line while open", () => {
    asApi("authenticated", insertLine(OPEN));
    asApi("service_role", insertLine(OPEN));
    expect(lines(OPEN)).toBe("2");
  });

  it.each(["authenticated", "service_role"] as const)("refuses a new or removed line from %s", (role) => {
    expect(() => asApi(role, insertLine(CLOSED))).toThrow(/sale_not_open/);
    expect(() => asApi(role, `delete from public.sale_items where sale_id='${CLOSED}';`)).toThrow(/sale_not_open/);
    expect(lines(CLOSED)).toBe("1");
  });
});
