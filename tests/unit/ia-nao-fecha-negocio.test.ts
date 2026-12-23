// A10 / E09: the AI moves cards between open stages and never closes a deal as won or lost
// without a person, whichever tool or path it takes.
import { describe, expect, it, vi } from "vitest";

import { createLeadHandler, moveLeadHandler } from "@/app/api/v1/leads/_handler";
import type { PublishedAgentConfig } from "@/lib/agent-engine/agent/agent-config";
import { buildOperatorStateTools } from "@/lib/agent-engine/agent/operator-state-tools";
import { avisoDoEspelhoRecusado } from "@/lib/agent-engine/edge/crm/move-lead-stage";
import { resolveDestinoDoAgente } from "@/lib/leads/agent-stage-sync";
import { encerraDemanda } from "@/lib/leads/encerramento";
import { moverLeadParaEtapaDeHandoff } from "@/lib/leads/handoff-stage-move";
import { crmCreateLead, crmMoveLeadStage } from "@/lib/mcp/tools/leads";
import { crmCloseDemand } from "@/lib/mcp/tools/retencao";
import { deriveActor } from "@/lib/mcp/auth";

const ORG = "11000000-0000-4000-8000-000000000001";
const LEAD = "11000000-0000-4000-8000-000000000002";
const FUNIL = "11000000-0000-4000-8000-000000000003";
const ABERTA = "11000000-0000-4000-8000-000000000004";
const GANHO = "11000000-0000-4000-8000-000000000005";

const negocio = {
  id: LEAD, organization_id: ORG, pipeline_id: FUNIL, stage_id: ABERTA, status: "open",
  contact_id: null, custom_fields: {}, won_reason: null, lost_reason: null,
};
const etapas = [
  { id: ABERTA, pipeline_id: FUNIL, organization_id: ORG, name: "Proposta", is_won: false, is_lost: false, is_archived: false },
  { id: GANHO, pipeline_id: FUNIL, organization_id: ORG, name: "Ganho", is_won: true, is_lost: false, is_archived: false },
];

/** Smallest Supabase double: answers reads from the rows above and records every write. */
function banco(rows: Record<string, unknown[]> = { crm_leads: [negocio], crm_stages: etapas }) {
  const escritas: { tabela: string; op: string; valor: unknown }[] = [];
  const from = (tabela: string) => {
    const filtros: [string, unknown][] = [];
    const achadas = () =>
      (rows[tabela] ?? []).filter((r) => filtros.every(([c, v]) => (r as Record<string, unknown>)[c] === v));
    const q: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "neq", "is", "in", "not", "contains"]) q[m] = () => q;
    q.eq = (c: string, v: unknown) => (filtros.push([c, v]), q);
    for (const op of ["insert", "update", "upsert", "delete"]) {
      q[op] = (valor: unknown) => (escritas.push({ tabela, op, valor }), q);
    }
    q.maybeSingle = async () => ({ data: achadas()[0] ?? null, error: null });
    q.single = q.maybeSingle;
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: achadas(), error: null }).then(ok);
    return q;
  };
  return {
    cliente: { from, rpc: async () => ({ data: null, error: null }) } as never,
    escritas,
    negocios: () => escritas.filter((e) => e.tabela === "crm_leads"),
    avisos: () => escritas.filter((e) => e.tabela === "agent_inbox_items"),
  };
}

const ia = { type: "ai_agent" as const, id: "agent-1", agent_id: "agent-1", role: "ai_operator" };
// The three identities the MCP server really produces for an outside caller (lib/mcp/auth.ts).
const externas = [
  ["integration key", deriveActor(["mcp:read", "mcp:write", "role:agent"], "tok-1")],
  ["administrator OAuth", deriveActor(["mcp:read", "mcp:write", "role:admin", "aud:mcp"], "tok-2")],
  ["key marked as AI by an administrator", deriveActor(["mcp:write", "actor:ai_agent", "role:agent"], "tok-3")],
] as const;
const ctxHandler = (actor: unknown = ia) => ({ organization_id: ORG, actor: actor as never, requestId: "req-1" });
const ctxMcp = (cliente: never, actor: unknown) =>
  ({ organizationId: ORG, actor, requestId: "req-1", supabase: cliente }) as never;

describe("the funnel mirror", () => {
  it("does not move the card into a won stage", () => {
    const destino = resolveDestinoDoAgente(
      [{ id: GANHO, name: "Ganho", agent_stage_hint: "won", is_archived: false, is_won: true }],
      "won",
      ABERTA,
    );
    expect(destino).toEqual({ move: false, motivo: "ganho_sem_pessoa", passo: "won", stageName: "Ganho" });
  });

  it("asks a person in the notice centre", () => {
    const aviso = avisoDoEspelhoRecusado({
      motivo: "ganho_sem_pessoa", detalhe: "", etapaDeDestino: "won", etapaDoFunil: "Ganho",
    });
    expect(aviso?.title).toBe("O assistente acha que um negócio foi ganho — confirme");
    expect(aviso?.body).toContain('"Ganho"');
  });
});

describe("tools and handlers", () => {
  it("crm_close_demand does not close for the house agent", async () => {
    const b = banco();
    const r = await crmCloseDemand.handler({ lead_id: LEAD, outcome: "won" } as never, ctxMcp(b.cliente, ia));
    expect(r).toMatchObject({ encerrado: false, motivo: "fecho_exige_pessoa" });
    expect(b.negocios()).toEqual([]);
    expect(b.avisos()).toHaveLength(1);
  });

  it.each(externas)("crm_move_lead_stage and crm_create_lead still close for an %s", async (_nome, actor) => {
    const movido = banco();
    await crmMoveLeadStage.handler({ lead_id: LEAD, to_stage_id: GANHO } as never, ctxMcp(movido.cliente, actor));
    expect(movido.negocios()).not.toEqual([]);
    const criado = banco();
    await crmCreateLead.handler(
      { pipeline_id: FUNIL, stage_id: GANHO, title: "Venda" } as never,
      ctxMcp(criado.cliente, actor),
    );
    expect(criado.negocios()).not.toEqual([]);
    expect([...movido.avisos(), ...criado.avisos()]).toEqual([]);
  });

  it("the move handler refuses the AI on any route", async () => {
    const b = banco();
    await expect(
      moveLeadHandler(b.cliente, ctxHandler(), LEAD, { to_stage_id: GANHO }),
    ).rejects.toMatchObject({ code: "fecho_exige_pessoa" });
    expect(b.negocios()).toEqual([]);
  });

  it("a refused creation points at the customer and tells the model what to do instead", async () => {
    const b = banco({ crm_stages: etapas, contacts: [{ id: "contact-9", organization_id: ORG }] });
    await expect(
      createLeadHandler(b.cliente, ctxHandler(), {
        pipeline_id: FUNIL, stage_id: GANHO, title: "Venda", contact_id: "contact-9",
      } as never),
    ).rejects.toMatchObject({ message: expect.stringContaining("etapa aberta") });
    expect(b.avisos()[0]!.valor).toMatchObject({ ref_kind: "contact", ref_id: "contact-9" });
  });

  it("the create handler refuses the AI on any route", async () => {
    const b = banco();
    await expect(
      createLeadHandler(b.cliente, ctxHandler(), { pipeline_id: FUNIL, stage_id: GANHO, title: "Venda" } as never),
    ).rejects.toMatchObject({ code: "fecho_exige_pessoa" });
    expect(b.negocios()).toEqual([]);
  });

  it("the shared closing function refuses the AI", async () => {
    const b = banco();
    await expect(
      encerraDemanda(b.cliente, ctxHandler(), { leadId: LEAD, desfecho: "won" }),
    ).rejects.toMatchObject({ code: "fecho_exige_pessoa" });
    expect(b.negocios()).toEqual([]);
  });

  it("an automatic handoff move never lands on a closing stage", async () => {
    const b = banco({
      crm_leads: [negocio],
      crm_stages: [{ ...etapas[1], slug: "atendimento-humano" }],
    });
    const r = await moverLeadParaEtapaDeHandoff(b.cliente, { organizationId: ORG, leadId: LEAD, reason: "requested_human" });
    expect(r.moveu).toBe(false);
    expect(b.negocios()).toEqual([]);
  });
});

describe("E09 — the move-card tool stays when only won and lost are mapped", () => {
  const montar = (hints: (string | null)[]) =>
    buildOperatorStateTools({
      agentConfig: {
        operatorEnabled: true, operatorToolIds: ["crm_move_lead_stage"], toolIds: [], pipelineIds: [FUNIL],
      } as unknown as PublishedAgentConfig,
      evidence: {
        ok: true, checkpointId: "c", messages: [],
        stages: hints.map((hint, i) => ({
          name: `E${i}`, description: null, agent_stage_hint: hint,
          is_won: hint === "won", is_lost: hint === "lost",
        })),
      },
      pool: vi.fn() as never, crmCfg: {} as never, ids: {} as never, idioma: "pt-BR", log: {} as never,
    }).mcpConfig.toolIds;

  it("keeps it", () => expect(montar([null, "won", "lost"])).toContain("crm_move_lead_stage"));
  it("still swaps it for the native one when an open stage is mapped", () =>
    expect(montar(["qualifying", "won", "lost"])).not.toContain("crm_move_lead_stage"));
});
