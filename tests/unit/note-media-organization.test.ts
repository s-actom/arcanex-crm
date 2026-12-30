// @vitest-environment node
/** A note only opens files of its own organization. */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const CONVERSATION = "aaaaaaaa-4444-4000-8000-000000000001";
const NOTE = "aaaaaaaa-5555-4000-8000-000000000001";

const h = vi.hoisted(() => ({ path: "", signed: [] as string[] }));

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({
    ok: true,
    organizationId: "aaaaaaaa-0000-4000-8000-000000000001",
    actor: { userId: "u", role: "agent" },
    idioma: "pt-BR",
    supabase: {
      from: () => {
        const q: Record<string, unknown> = {};
        q.select = q.eq = () => q;
        q.maybeSingle = async () => ({ data: { media_storage_path: h.path, media_mime: "application/pdf" }, error: null });
        return q;
      },
    },
  }),
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/contacts/session-sees", () => ({ refuseUnseen: async () => null }));
vi.mock("@/lib/inbox/conversa-ao-alcance", () => ({ conversaForaDoAlcance: async () => null }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: {
      from: (bucket: string) => ({
        createSignedUrl: async (p: string) => {
          h.signed.push(`${bucket}:${p}`);
          return { data: { signedUrl: "https://storage.test/signed" }, error: null };
        },
      }),
    },
  }),
}));

async function open(path: string): Promise<Response> {
  h.path = path;
  const { GET } = await import("@/app/api/v1/conversations/[id]/notes/[noteId]/media/route");
  return GET(new NextRequest("http://localhost/x"), {
    params: Promise.resolve({ id: CONVERSATION, noteId: NOTE }),
  });
}

beforeEach(() => {
  h.signed = [];
});

describe("note attachment", () => {
  it.each([
    ["of its own conversation", `${A}/${CONVERSATION}/file.pdf`],
    ["kept from a conversation merged into this one", `${A}/aaaaaaaa-4444-4000-8000-000000000009/file.pdf`],
  ])("serves a file %s", async (_label, path) => {
    expect((await open(path)).status).toBe(302);
    expect(h.signed).toEqual([`internal-media:${path}`]);
  });

  it.each([
    ["another organization's folder", `${B}/${CONVERSATION}/file.pdf`],
    ["a relative segment", `${A}/../${B}/file.pdf`],
  ])("answers 404 for %s and signs nothing", async (_label, path) => {
    const res = await open(path);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: "not_found" } });
    expect(h.signed).toEqual([]);
  });
});
