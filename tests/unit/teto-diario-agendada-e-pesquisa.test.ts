import { beforeEach, describe, expect, it, vi } from "vitest";

/** Scheduled messages and the satisfaction question count towards the number's daily cap. */
const h = vi.hoisted(() => ({
  send: vi.fn(async () => ({ id: "m1", status: "sent" })),
  cap: vi.fn(),
  record: vi.fn(),
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: h.send }));
vi.mock("@/lib/automation/throttle", () => ({ checkDailyLimit: h.cap, espacarEnvio: vi.fn() }));
vi.mock("@/lib/agent-engine/pacing/ledger-supabase", () => ({ registrarEnvioNoLedger: h.record }));
vi.mock("@/lib/automation/janela-do-canal", () => ({ adiarAteAJanelaAbrir: vi.fn(async () => null) }));
vi.mock("@/lib/atendimento/origem", () => ({
  beginServiceAtOrigin: vi.fn(async () => ({ conversation_id: "conv" })),
}));

import { encaminharAgendamento } from "@/lib/agendamento-mensagem/envio";
import { pedirSatisfacao } from "@/lib/atendimento/satisfacao";

const agendada = {
  id: "a1",
  organization_id: "o",
  contact_id: "c",
  channel_session_id: "s",
  created_by_user_id: "u",
  body: "oi",
};

function admin() {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "lt", "insert", "update"]) chain[m] = () => chain;
  chain.maybeSingle = async () => ({ data: { id: "p1", settings: {}, locale: "pt-BR", is_blocked: false }, error: null });
  return { from: () => chain } as never;
}

const pergunta = () =>
  pedirSatisfacao(admin(), {
    organizationId: "o",
    conversationId: "conv",
    contactId: "c",
    channelSessionId: "s",
    exigirOpcaoLigada: false,
    requestId: "r",
  });

beforeEach(() => {
  h.send.mockClear();
  h.record.mockClear();
});

describe("at the cap", () => {
  beforeEach(() => h.cap.mockResolvedValue({ allowed: false, reason: "daily_limit" }));

  it("a scheduled message waits", async () => {
    expect(await encaminharAgendamento(admin(), agendada)).toEqual({ desfecho: "teto_diario" });
    expect(h.send).not.toHaveBeenCalled();
  });

  it("the satisfaction question is not asked", async () => {
    expect(await pergunta()).toEqual({ pedida: false, motivo: "teto_diario" });
    expect(h.send).not.toHaveBeenCalled();
  });
});

describe("under the cap", () => {
  beforeEach(() => h.cap.mockResolvedValue({ allowed: true }));

  it("both count what they send", async () => {
    await encaminharAgendamento(admin(), agendada);
    await pergunta();
    expect(h.record).toHaveBeenCalledTimes(2);
  });
});
