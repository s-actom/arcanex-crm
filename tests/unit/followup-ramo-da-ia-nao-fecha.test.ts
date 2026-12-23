/**
 * F8: a `move_lead` reached through an AI classification may not close the deal. Two halves:
 * the tick tells the adapter who chose the path, and the adapter acts on it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { moveLeadHandler, recusaFechoSemPessoa } = vi.hoisted(() => ({
  moveLeadHandler: vi.fn(async () => undefined),
  recusaFechoSemPessoa: vi.fn(async () => {
    throw new Error("fecho_exige_pessoa");
  }),
}));
vi.mock("@/app/api/v1/leads/_handler", () => ({ moveLeadHandler }));
vi.mock("@/lib/leads/fecho-exige-pessoa", async (original) => ({
  ...(await original<typeof import("@/lib/leads/fecho-exige-pessoa")>()),
  recusaFechoSemPessoa,
}));

import {
  createSupabaseAdminClient,
  runFollowupTick,
  type AdminClient,
  type TickDeps,
} from "@/lib/followup/engine";
import type { EnrollmentRow } from "@/lib/followup/node-handlers";
import { flowGraphSchema } from "@/lib/followup/graph-schema";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const GANHO = "33333333-3333-4333-8333-333333333333";
const ABERTA = "44444444-4444-4444-8444-444444444444";

const em = { x: 0, y: 0 };
const sempre = (source: string, target: string, n = 0) => ({
  id: `e-${source}-${target}-${n}`,
  source,
  target,
  condition: { type: "always" },
});

const grafo = flowGraphSchema.parse({
  nodes: [
    { id: "t", type: "trigger", label: "t", position: em, config: {} },
    {
      id: "c1",
      type: "ai_classify",
      label: "c1",
      position: em,
      config: { classes: ["quente"], grace_timeout_ms: 900_000, target: "last_reply" },
    },
    { id: "mv", type: "move_lead", label: "mv", position: em, config: { stage_id: GANHO } },
    { id: "fim", type: "end", label: "fim", position: em, config: { outcome: "converted" } },
  ],
  edges: [
    sempre("t", "c1"),
    { id: "quente", source: "c1", target: "mv", condition: { type: "class_match", value: "quente" } },
    sempre("c1", "fim", 1),
    sempre("mv", "fim"),
  ],
});

// Every AI branch goes to one node, and a condition on the answer picks the path afterwards.
const convergente = flowGraphSchema.parse({
  nodes: [
    ...grafo.nodes,
    {
      id: "cond",
      type: "condition",
      label: "cond",
      position: em,
      config: { checks: [{ field: "last_outcome", op: "eq", value: "quente" }] },
    },
  ],
  edges: [
    sempre("t", "c1"),
    { id: "quente", source: "c1", target: "cond", condition: { type: "class_match", value: "quente" } },
    sempre("c1", "cond", 1),
    { id: "sim", source: "cond", target: "mv", condition: { type: "cond_result", value: true } },
    { id: "nao", source: "cond", target: "fim", condition: { type: "cond_result", value: false } },
    sempre("cond", "fim", 1),
    sempre("mv", "fim"),
  ],
});

async function escolha(trilha: string[], desenho = grafo): Promise<unknown> {
  const inscricao = {
    id: "e1",
    organization_id: ORG,
    pointer_id: "p1",
    version_id: "v1",
    contact_id: CONTATO,
    conversation_id: null,
    current_node_id: "mv",
    status: "active",
    next_eval_at: new Date().toISOString(),
    claimed_until: null,
    attempts: 0,
    max_attempts: 3,
    last_error: null,
    steps_taken: 1,
    outcome: null,
    cancel_reason: null,
    started_at: new Date().toISOString(),
    completed_at: null,
    updated_at: new Date().toISOString(),
  } satisfies EnrollmentRow;
  const fila: EnrollmentRow[] = [inscricao];
  let recebido: unknown;
  const db = {
    claimDueEnrollments: async () => fila.splice(0),
    loadFlowGraph: async () => desenho,
    loadLeadFacts: async () => ({ lead_stage: "a", tags: [], contact_name: null, custom_fields: {} }),
    loadEnrollmentEvents: async () => trilha.map((node_id) => ({ node_id, event_type: "ai_classified", payload: {} })),
    insertEnrollmentEvent: async () => ({ inserted: true }),
    updateEnrollment: async () => undefined,
    moverLeadNoFunil: async (item: unknown) => void (recebido = item),
    loadLastInboundBody: async () => null,
    loadFlowPointerName: async () => null,
    insertDeadInboxItem: async () => undefined,
    persistirRespostaFollowup: async () => undefined,
  } as unknown as AdminClient;
  await runFollowupTick({ db, clock: () => new Date(), enqueueJob: async () => undefined } as TickDeps);
  return (recebido as { escolhidoPelaIA?: boolean }).escolhidoPelaIA;
}

/** Just the three reads the adapter makes; the open-stage one is the only ordered stage query. */
function banco(statusDoNegocio: string) {
  return {
    from(tabela: string) {
      let ordenada = false;
      const q: Record<string, unknown> = {};
      for (const metodo of ["select", "eq", "limit"]) q[metodo] = () => q;
      q.order = () => ((ordenada = true), q);
      q.maybeSingle = async () => ({
        error: null,
        data:
          tabela === "crm_leads"
            ? { id: "lead-1", status: statusDoNegocio }
            : ordenada
              ? { id: ABERTA }
              : { pipeline_id: "funil", name: "Ganho", is_won: true, is_lost: false },
      });
      return q;
    },
  } as never;
}

const mover = (status: string, escolhidoPelaIA: boolean) =>
  createSupabaseAdminClient(banco(status)).moverLeadNoFunil!({
    organization_id: ORG,
    contact_id: CONTATO,
    enrollment_id: "e1",
    config: { stage_id: GANHO },
    escolhidoPelaIA,
  });

const destinos = () => (moveLeadHandler.mock.calls as unknown[][]).map((c) => c[3]);

beforeEach(() => {
  moveLeadHandler.mockClear();
  recusaFechoSemPessoa.mockClear();
});

describe("follow-up branch chosen by the AI", () => {
  it("the tick says the AI chose the path only when a classification was on it", async () => {
    expect(await escolha(["c1"])).toBe(true);
    expect(await escolha([])).toBe(false);
  });

  it("branches that converge and are told apart by last_outcome are still the AI's choice", async () => {
    expect(await escolha(["c1", "cond"], convergente)).toBe(true);
  });

  it("a won stage reached that way becomes the last open stage plus a notice", async () => {
    await expect(mover("open", true)).rejects.toThrow("fecho_exige_pessoa");
    expect(destinos()).toEqual([{ to_stage_id: ABERTA }]);
    expect(recusaFechoSemPessoa).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ leadId: "lead-1", movidoParaAUltimaAberta: true }),
    );
  });

  it("a deal a person already closed is left alone", async () => {
    await mover("won", true);
    expect(destinos()).toEqual([]);
    expect(recusaFechoSemPessoa).not.toHaveBeenCalled();
  });

  it("a path written by a person still closes", async () => {
    await mover("open", false);
    expect(destinos()).toEqual([{ to_stage_id: GANHO }]);
  });
});
