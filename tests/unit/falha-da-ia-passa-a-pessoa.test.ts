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
/** What the one reading of the facts returns: a question, nobody on it, nothing sent. */
const fatos = {
  proibido: false, com_pessoa: false, pendentes: [{ type: "text", body: "Quanto custa?" }], ditas: [],
  outro_turno: false, rascunho: false, assistido: false, fora: false, correcoes: 0, tipo: "inbound_turn", este_respondeu: false, pessoa_devida: null,
};

/** Queue plus one conversation; the mark of a turn still to close behaves like the real column. */
function banco(estado: Record<string, unknown> = {}, jobs = [job]) {
  const fechados = new Set<string>();
  const query = vi.fn(async (sql: string, v: unknown[] = []) => {
    if (sql.includes("pg_try_advisory_lock")) return { rows: [{ ok: true }] };
    // The claim that keeps one handover per conversation at a time.
    if (sql.includes("'{passagem_por_falha}'")) return { rows: [], rowCount: 1 };
    if (sql.includes("select id from job_queue")) return { rows: jobs.filter((j) => !fechados.has(j.id)) };
    if (sql.includes("returning id, organization_id, contact_id, kind, status, last_error, payload")) return { rows: [{ ...job, status: "dead" }] };
    if (sql.includes("(payload - 'fecho_pendente'")) fechados.add(v[0] as string);
    if (sql.includes("as com_pessoa")) return { rows: [{ ...fatos, ...estado }] };
    return { rows: [] };
  });
  return { query, connect: async () => ({ query, release: () => undefined }) } as never;
}

beforeEach(() => vi.clearAllMocks());

describe("dead turn", () => {
  it("hands the conversation to a person, once", async () => {
    const db = banco();
    await passarFalhasDaIaParaPessoa(db, log);
    await passarFalhasDaIaParaPessoa(db, log);
    expect(mocks.handoff).toHaveBeenCalledOnce();
    expect(mocks.handoff.mock.calls[0]![1]).toEqual({ tenantId: "org-1", leadId: "contact-1", conversationId: "conv-1" });
    // Members who cannot see the conversation read the notice: no customer name in its title.
    // The team reads why: a failure, not "the assistant had low confidence".
    expect(mocks.handoff.mock.calls[0]![2].passagem.motivoCodigo).toBe("falha_da_ia");
    expect(mocks.handoff.mock.calls[0]![2].inboxTitle).toBe("A IA não conseguiu responder a um cliente — assuma a conversa");
  });

  it.each([
    ["already with a person, handed over or closed", { com_pessoa: true }],
    ["already answered", { pendentes: null }],
    ["one we may not write to", { proibido: true }],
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
