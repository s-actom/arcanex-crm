/** A stage marked "needs a person" hands the conversation over, and a refused read is visible. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const resposta = vi.hoisted(() => ({ atual: { data: null as unknown, error: null as unknown } }));
const consulta = vi.hoisted(() => ({ select: "" }));
const avisos = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock("@/lib/logger", () => ({ logger: { ...avisos, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const cadeia = {
      select: (s: string) => ((consulta.select = s), cadeia),
      eq: () => cadeia,
      maybeSingle: async () => resposta.atual,
    };
    return { from: () => cadeia };
  },
}));

import { checkG4Stage } from "./triggers";

const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";

describe("checkG4Stage", () => {
  beforeEach(() => avisos.warn.mockClear());

  it("names the foreign key, because the column alone is refused by PostgREST", async () => {
    resposta.atual = { data: { crm_stages: { requires_human: true, organization_id: ORG } }, error: null };
    expect(await checkG4Stage(LEAD, ORG)).toBe(true);
    expect(consulta.select).toContain("crm_stages!crm_leads_stage_id_fkey(");
  });

  it("a stage from another organization never hands over", async () => {
    resposta.atual = { data: { crm_stages: { requires_human: true, organization_id: LEAD } }, error: null };
    expect(await checkG4Stage(LEAD, ORG)).toBe(false);
  });

  it("a refused read is logged instead of passing for an ordinary stage", async () => {
    resposta.atual = { data: null, error: { code: "PGRST200", message: "no relationship" } };
    expect(await checkG4Stage(LEAD, ORG)).toBe(false);
    expect(avisos.warn).toHaveBeenCalledOnce();
  });
});
