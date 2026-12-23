/**
 * 9803 (V23) — THE AI KNOWLEDGE BUCKET IS REACHED ONLY THROUGH THE ROUTES.
 *
 * Every knowledge route uses the service role after checking `manager`. No session
 * policy exists for `ai-policy`, so no role puts, reads or deletes by itself.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { GOV_ADMIN, GOV_AGENT_A, GOV_MANAGER, GOV_ORG, GOV_VIEWER, countAs, seedGov, sql, writeCountAs } from "./gov-helpers";

const ARQUIVO = `${GOV_ORG}/base/9803.pdf`;
const PAPEIS = [["viewer", GOV_VIEWER], ["agent", GOV_AGENT_A], ["manager", GOV_MANAGER], ["admin", GOV_ADMIN]] as const;

beforeAll(() => {
  seedGov();
  sql(`
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select, insert, update, delete on storage.objects to authenticated;
    insert into storage.buckets (id, name) values ('ai-policy', 'ai-policy') on conflict do nothing;
    insert into storage.objects (bucket_id, name) values ('ai-policy', '${ARQUIVO}');
  `);
});

describe.each(PAPEIS)("ai-policy — %s", (papel, usuario) => {
  it("não lê, não põe e não apaga pela sessão", () => {
    expect(countAs(usuario, "select count(*) from storage.objects where bucket_id = 'ai-policy';")).toBe(0);
    expect(writeCountAs(usuario, `insert into storage.objects (bucket_id, name) values ('ai-policy', '${GOV_ORG}/x/${papel}.pdf')`)).toBe(0);
    expect(writeCountAs(usuario, "delete from storage.objects where bucket_id = 'ai-policy'")).toBe(0);
  });
});

it("controlo: o ficheiro semeado continua lá para o servidor", () => {
  expect(sql("select count(*) from storage.objects where bucket_id = 'ai-policy';")).toBe("1");
});
