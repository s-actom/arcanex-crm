/**
 * The gate in front of one record: hidden is the route's own "not found"; a read that failed is a 500,
 * never a missing record.
 */
import { describe, expect, it, vi } from "vitest";

import { refuseUnseen } from "@/lib/contacts/session-sees";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const ID = "aaaaaaaa-1111-4000-8000-000000000001";

function authz(rows: Array<{ id: string }> | null, error: { code: string; message: string } | null) {
  const query = { select: () => query, eq: () => query, in: async () => ({ data: rows, error }) };
  return {
    ok: true,
    via: "session",
    organizationId: ORG,
    papelDaSessao: "agent",
    idioma: "es",
    supabase: {
      rpc: async () => ({ data: [{ organization_id: ORG, org_wide_read: false }], error: null }),
      from: () => query,
    },
  } as never;
}

describe("refuseUnseen", () => {
  it("a hidden record answers the route's own sentence, in the caller's language", async () => {
    const res = await refuseUnseen(authz([], null), "conversations", ID, "req");
    expect(res?.status).toBe(404);
    expect((await res!.json()).error.message).toBe("Conversación no encontrada.");
  });

  it("a failed read is 500, not 'not found'", async () => {
    const res = await refuseUnseen(authz(null, { code: "XX000", message: "boom" }), "conversations", ID, "req");
    expect(res?.status).toBe(500);
    expect((await res!.json()).error.code).toBe("internal_error");
  });

  it("a visible record goes on", async () => {
    expect(await refuseUnseen(authz([{ id: ID }], null), "conversations", ID, "req")).toBeNull();
  });
});
