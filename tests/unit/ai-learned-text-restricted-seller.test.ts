/** A restricted seller gets none of the AI-distilled text from the routes that read it with the service key. */
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { GET as proposals } from "@/app/api/v1/ai/agents/[id]/proposals/route";
import { GET as version } from "@/app/api/v1/ai/memory/versions/[id]/route";
import { GET as memory } from "@/app/api/v1/ai/memory/route";

const ORG = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";

vi.mock("@/lib/api/auth-dual", () => ({
  tetoDeEscritaDoToken: vi.fn(async () => null),
  resolveAuthDual: vi.fn(async () => ({
    ok: true,
    via: "session",
    organizationId: "11111111-1111-4111-8111-111111111111",
    papelDaSessao: "agent",
    supabase: { rpc: async () => ({ data: [], error: null }) },
    actor: { type: "user", id: "u1" },
  })),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      throw new Error(`service key used on ${table}`);
    },
  }),
}));

const req = () => new NextRequest("http://localhost/x");
const ctx = { params: Promise.resolve({ id: ID }) };
const body = async (response: Response) => (await response.json()) as { data: unknown };

describe(`restricted seller of ${ORG}`, () => {
  it("lists no proposals", async () => {
    expect((await body(await proposals(req(), ctx))).data).toEqual({ items: [] });
  });

  it("reads no company memory", async () => {
    expect((await body(await memory(req()))).data).toEqual({ document: null, versions: [], entries: [] });
  });

  it("finds no memory version", async () => {
    expect((await version(req(), ctx)).status).toBe(404);
  });
});
