/**
 * V27 — `crm_stages.keeps_won` ("a won deal stays won here") has a surface: the stage
 * API, the stage editor and the funnel file that copies a board between companies.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { patchDePapel, papelDaEtapa } from "@/app/app/settings/tenant/pipelines/_stages";
import { audit } from "@/lib/audit";
import {
  blueprintDeFunis,
  funilJaAplicado,
  lerBlueprintDeFunis,
} from "@/lib/templates/blueprint-de-funis";
import { PIPE, authOk, funil, makeDb } from "@/tests/helpers/stages-db-double";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

beforeEach(() => vi.clearAllMocks());

async function patch(stageId: string, body: unknown) {
  const { PATCH } = await import("@/app/api/v1/pipelines/[id]/stages/[stageId]/route");
  const req = new NextRequest(`http://x/api/v1/pipelines/${PIPE}/stages/${stageId}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
  return PATCH(req, { params: Promise.resolve({ id: PIPE, stageId }) });
}

const flags = () =>
  Object.fromEntries(funil().map((e) => [e.is_won ? "won" : e.is_lost ? "lost" : "plain", e.id]));

describe("stage API", () => {
  it("marks a plain stage, returns the mark and audits it", async () => {
    authOk();
    const db = makeDb({ stages: funil() });
    const res = await patch(flags().plain!, { keeps_won: true });

    expect(res.status).toBe(200);
    expect(db.escritas[0]?.patch).toMatchObject({ keeps_won: true });
    const { data } = (await res.json()) as { data: { etapas: { id: string; keeps_won: boolean }[] } };
    expect(data.etapas.find((e) => e.id === flags().plain)?.keeps_won).toBe(true);
    expect(vi.mocked(audit).mock.calls[0]?.[0]).toMatchObject({
      action: "pipeline.stage_updated",
      metadata: { pedido: { keeps_won: true } },
    });
  });

  it.each(["won", "lost"])("refuses the mark on the %s stage, writing nothing", async (kind) => {
    authOk();
    const db = makeDb({ stages: funil() });
    const res = await patch(flags()[kind]!, { keeps_won: true });

    expect(res.status).toBe(422);
    expect(db.escritas).toEqual([]);
  });

  it("a stage that becomes the lost one drops the mark", async () => {
    authOk();
    const plain = flags().plain!;
    const db = makeDb({
      stages: funil().map((e) => (e.id === plain ? { ...e, keeps_won: true } : e)),
    });
    const res = await patch(plain, { is_lost: true });

    expect(res.status).toBe(200);
    expect(db.tabelas.crm_stages.find((e) => e.id === plain)).toMatchObject({
      is_lost: true,
      keeps_won: false,
    });
  });
});

describe("stage editor", () => {
  const stage = { id: "s", name: "Shipped", is_won: false, is_lost: false };

  it("offers the mark as one more outcome role", () => {
    expect(papelDaEtapa({ ...stage, keeps_won: true })).toBe("pos_venda");
    expect(patchDePapel(stage, "pos_venda")).toEqual({ keeps_won: true });
    expect(patchDePapel({ ...stage, keeps_won: true }, "nenhum")).toEqual({ keeps_won: false });
    // The server drops the mark when the stage becomes won or lost.
    expect(patchDePapel({ ...stage, keeps_won: true }, "lost")).toEqual({ is_lost: true });
    expect(patchDePapel(stage, "nenhum")).toEqual({});
  });
});

describe("funnel file", () => {
  const rows = [
    { pipeline_id: "p", name: "Paid", color: null, is_won: true, is_lost: false, keeps_won: false },
    { pipeline_id: "p", name: "Shipped", color: null, is_won: false, is_lost: false, keeps_won: true },
  ];
  const file = blueprintDeFunis([{ id: "p", name: "Orders", description: null }], rows);

  it("carries the mark from export to import", () => {
    const read = lerBlueprintDeFunis(JSON.parse(JSON.stringify(file)));
    expect(read.ok && read.itens[0]!.etapas.map((e) => e.keeps_won === true)).toEqual([false, true]);
  });

  it("a board without the mark is not the same board", () => {
    const unmarked = file.itens[0]!.etapas.map((e) => ({ ...e, keeps_won: false }));
    expect(
      funilJaAplicado(file.itens[0]!, [{ name: "Orders", is_archived: false, etapas: unmarked }]),
    ).toBe(false);
  });
});
