// A11: when the AI gives up (model down, timeout, invalid response, attempts exhausted, lease expired,
// send refused for good), a person gets the conversation, once.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ handoff: vi.fn(), fail: vi.fn() }));
vi.mock("@/lib/agent-engine/agent/human-handoff", async (original) => ({
  ...(await original<object>()), performHumanHandoff: mocks.handoff,
}));
vi.mock("@/lib/agent-engine/queue/queue", async (original) => ({
  ...(await original<object>()), failJob: mocks.fail, cancelJob: vi.fn(),
}));
vi.mock("@/lib/agent-engine/queue/claim", () => ({ claimOfJob: () => ({ acquired_at: "t" }) }));

import { passarFalhasDaIaParaPessoa } from "@/lib/agent-engine/agent/passagem-por-falha";
import { disporJobAposFalha } from "@/workers/agent-worker/dispor-job-apos-falha";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
const job = {
  id: "job-1", organization_id: "org-1", contact_id: "contact-1", kind: "inbound_turn",
  payload: { conversation_id: "conv-1" },
};
const conversa = {
  status: "ai_handling", nome: "Marta Albuquerque", assigned_to_user_id: null, silenciada: false, force_human: false, respondida: false,
};

/** Queue plus one conversation; the claim mark behaves like the real column. */
function banco(estado: Record<string, unknown> = {}, jobs = [job]) {
  const marcados = new Set<string>();
  const query = vi.fn(async (sql: string, v: unknown[] = []) => {
    if (sql.includes("for update skip locked")) {
      const livre = jobs.filter((j) => !marcados.has(j.id));
      livre.forEach((j) => marcados.add(j.id));
      return { rows: livre };
    }
    if (sql.includes("payload - ")) return marcados.delete(v[0] as string), { rows: [] };
    if (sql.includes("from conversations")) return { rows: [{ ...conversa, ...estado }] };
    return { rows: [] };
  });
  return { query } as never;
}

beforeEach(() => vi.clearAllMocks());

describe("dead turn", () => {
  it("hands the conversation to a person, once", async () => {
    const db = banco();
    await passarFalhasDaIaParaPessoa(db, log);
    await passarFalhasDaIaParaPessoa(db, log);
    expect(mocks.handoff).toHaveBeenCalledOnce();
    expect(mocks.handoff.mock.calls[0]![1]).toEqual({ tenantId: "org-1", leadId: "contact-1", conversationId: "conv-1" });
    // The notice says who the customer is.
    expect(mocks.handoff.mock.calls[0]![2].inboxTitle).toContain("Marta Albuquerque");
  });

  it.each([
    ["already with a person", { assigned_to_user_id: "user-1" }],
    ["already handed over", { silenciada: true }],
    ["closed", { status: "resolved" }],
    ["already answered", { respondida: true }],
  ])("does nothing when the conversation is %s", async (_nome, estado) => {
    await passarFalhasDaIaParaPessoa(banco(estado), log);
    expect(mocks.handoff).not.toHaveBeenCalled();
  });

  it("is tried again when the handoff itself fails", async () => {
    mocks.handoff.mockRejectedValueOnce(new Error("db down"));
    const db = banco();
    await passarFalhasDaIaParaPessoa(db, log);
    await passarFalhasDaIaParaPessoa(db, log);
    expect(mocks.handoff).toHaveBeenCalledTimes(2);
  });

  it("is handed over as soon as the worker gives the job up", async () => {
    mocks.fail.mockResolvedValue({ ...job, status: "dead" });
    await disporJobAposFalha(banco(), job as never, "w", new Error("model timeout"), false, log);
    expect(mocks.handoff).toHaveBeenCalledOnce();
  });

  it("is left alone while there are retries left", async () => {
    mocks.fail.mockResolvedValue({ ...job, status: "pending" });
    await disporJobAposFalha(banco(), job as never, "w", new Error("model timeout"), false, log);
    expect(mocks.handoff).not.toHaveBeenCalled();
  });
});
