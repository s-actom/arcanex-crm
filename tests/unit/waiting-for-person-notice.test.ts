import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/ai/inbox/route";
import { WAITING_FOR_PERSON_NOTICE } from "@/lib/agent-engine/agent/fim/waiting-for-person";
import { kindLabel } from "@/lib/ai/agent-inbox-copy";
import { AVISOS_DA_REGRA, AVISOS_DOS_PEDIDOS } from "@/lib/ai/decisao/pedidos";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMAS, type Idioma } from "@/lib/i18n/idiomas";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/contacts/session-sees", () => import("./helpers/opcao-desligada"));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

/**
 * The notice "a customer is waiting for a person", as the team reads it. It has one kind, whoever
 * noticed: Jev, the rule on an audio, or the AI that is answering. The label names the request
 * and the body says who noticed it.
 */
const ORG = "11111111-1111-4111-8111-111111111111";
const CONVERSATION = "22222222-2222-4222-8222-222222222222";
const KIND = "jev_pedido_de_humano";
const LABEL = "Pedido para falar com uma pessoa";

/** What the Central reads. Nothing outside this list may decide whether the notice shows. */
let tables: string[] = [];
function database(rows: Record<string, unknown[]>) {
  return {
    from(table: string) {
      tables.push(table);
      const filters: Record<string, unknown> = {};
      const chain = {
        select: () => chain,
        order: () => chain,
        limit: () => chain,
        in: () => chain,
        range: () => chain,
        gte: () => chain,
        lt: () => chain,
        or: () => chain,
        is: () => chain,
        eq: (k: string, v: unknown) => {
          filters[k] = v;
          return chain;
        },
        then: (resolve: (d: unknown) => unknown) => {
          const data = ((rows[table] ?? []) as Record<string, unknown>[]).filter(
            (r) => filters.severity === undefined || r.severity === filters.severity,
          );
          return Promise.resolve({ data, error: null, count: data.length }).then(resolve);
        },
      };
      return chain;
    },
  };
}
const notice = (title: string, body: string) => ({
  id: "33333333-3333-4333-8333-333333333333",
  kind: KIND,
  severity: "warn",
  title,
  body,
  ref_kind: "conversation",
  ref_id: CONVERSATION,
  negocios: null,
  status: "open",
  created_at: "2026-12-23T10:00:00Z",
});

async function central(item: ReturnType<typeof notice>, idioma: Idioma = "pt-BR") {
  tables = [];
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: ORG, role: "agent", name: "Org" },
    user: { id: "44444444-4444-4444-8444-444444444444", idioma },
  } as Awaited<ReturnType<typeof requireRole>>);
  vi.mocked(createAdminClient).mockReturnValue(
    database({ agent_inbox_items: [item] }) as unknown as ReturnType<typeof createAdminClient>,
  );
  vi.mocked(createClient).mockResolvedValue(
    database({ conversations: [{ id: CONVERSATION }], agent_inbox_items: [item] }) as unknown as Awaited<ReturnType<typeof createClient>>,
  );
  const response = await GET(new NextRequest("http://localhost/api/v1/ai/inbox"));
  expect(response.status).toBe(200);
  return (await response.json()).data.items as Array<{ title: string; body: string; kind: string; destination: { href?: string } }>;
}
beforeEach(() => vi.clearAllMocks());

describe("in the Central", () => {
  it("shows with Jev off: it reads neither the settings of the company nor any key", async () => {
    const [item] = await central(notice(WAITING_FOR_PERSON_NOTICE.title, WAITING_FOR_PERSON_NOTICE.body));
    expect(item).toMatchObject({ kind: KIND, title: WAITING_FOR_PERSON_NOTICE.title });
    expect(item!.destination.href).toBe(`/app/inbox/${CONVERSATION}`);
    expect(tables).toContain("agent_inbox_items");
    expect(tables.filter((t) => /organizations|credential|jev|binding/.test(t))).toEqual([]);
  });

  it.each([
    ["Jev", AVISOS_DOS_PEDIDOS.humano],
    ["the rule on an audio", AVISOS_DA_REGRA.humano],
  ])("one opened by %s before the update still reads well: its own text, and a label that is true", async (_who, old) => {
    const [item] = await central(notice(old.titulo, old.corpo));
    expect(item).toMatchObject({ title: old.titulo, body: old.corpo });
    expect(item!.destination.href).toBe(`/app/inbox/${CONVERSATION}`);
    expect(kindLabel(item!.kind)).toBe(LABEL);
  });
});

/** Catalogues of the languages still being finished: no company can choose them yet. */
const UNFINISHED = ["tr", "zh-CN"].map(
  (code) => [code, JSON.parse(readFileSync(`lib/i18n/traducoes/${code}.json`, "utf8")) as Record<string, string>] as const,
);

describe("in every language", () => {
  it("the label names the request, and never who noticed it", () => {
    const labels = [
      ...IDIOMAS.map((i) => kindLabel(KIND, (t) => traduzir(t, i))),
      ...UNFINISHED.map(([, catalogue]) => kindLabel(KIND, (t) => catalogue[t] ?? "")),
    ];
    expect(labels.filter((l) => l === "" || /jev/i.test(l))).toEqual([]);
    // European Portuguese says it with the same words as Brazilian Portuguese; the others do not.
    expect(new Set(labels).size).toBe(labels.length - 1);
  });

  it.each([WAITING_FOR_PERSON_NOTICE.title, WAITING_FOR_PERSON_NOTICE.body])("%s", (text) => {
    const texts = [...IDIOMAS.map((i) => traduzir(text, i)), ...UNFINISHED.map(([, catalogue]) => catalogue[text] ?? "")];
    expect(texts).not.toContain("");
    expect(new Set(texts).size, "each language has its own").toBe(texts.length);
  });
});
