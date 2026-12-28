/**
 * A copy delivered to the data subject is complete or the request fails: any
 * section that cannot be read rejects, and calls logged before the record
 * existed are delivered by number.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ admin: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mock.admin }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));
import { collectExportData } from "@/lib/lgpd/export-collector";
import { clienteEmMemoria } from "@/tests/helpers/coletor-em-memoria";

const ORG = "tenant-a";
const CONTACT = "contact-a";
const request = { organizationId: ORG, requestId: "export-1", contactId: CONTACT, externalCustomerId: null };
let ilegivel: string | null;
let rows: Record<string, Record<string, unknown>[]>;

const chamada = (id: string, peer_phone: string, extra: Record<string, unknown> = {}) => ({
  id, organization_id: ORG, contact_id: null, lead_id: null, peer_phone,
  started_at: "2026-09-15T00:00:00Z", ...extra,
});

beforeEach(() => {
  ilegivel = null;
  rows = {
    organizations: [{ id: ORG, legal_name: "Org", display_name: "Org", dpo_email: null }],
    contacts: [
      { id: CONTACT, organization_id: ORG, name: "A", phone_number: "+351912345678", is_anonymized: false, created_at: "2026-09-15T00:00:00Z" },
    ],
    voice_calls: [
      chamada("sem-ficha", "351912345678"),
      chamada("de-outro", "351933333333"),
    ],
  };
  mock.admin.mockReturnValue(
    clienteEmMemoria({
      linhas: () => rows,
      erro: (t) => (t === ilegivel ? { code: "57014", message: "statement timeout" } : null),
    }),
  );
});

describe("LGPD export completeness", () => {
  it.each(["voice_calls", "messages", "conversations", "activities", "appointments"])(
    "rejects when %s cannot be read",
    async (tabela) => {
      ilegivel = tabela === "appointments" ? "calendar_appointments" : tabela === "activities" ? "crm_lead_activities" : tabela;
      await expect(collectExportData(request)).rejects.toThrow(/failed|unavailable/);
    },
  );

  it("delivers the calls of the number that have no record", async () => {
    const payload = await collectExportData(request);
    expect(payload.voice_calls.map((c) => c.id)).toEqual(["sem-ficha"]);
  });

  it("does not deliver them when another record holds the same number", async () => {
    rows.contacts!.push({ id: "contact-b", organization_id: ORG, phone_number: "+351912345678", is_anonymized: false });
    const payload = await collectExportData(request);
    expect(payload.voice_calls).toEqual([]);
  });
});
