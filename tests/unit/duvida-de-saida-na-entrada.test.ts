/** A possible opt-out arriving by any channel is recorded at ingestion, where the hold starts. */
import { describe, expect, it, vi } from "vitest";

const open = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/opt-out/revisao", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  abrirDuvidaDeSaida: open,
}));
// The wording itself is tested with the detector; here only what ingestion does with it.
vi.mock("@/lib/opt-out/deteccao", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ehPedidoDeOptOut: () => false,
  ehOptOutProvavel: (text: string) => text === "maybe stop",
}));

import { aplicarEfeitosPosEntrada } from "@/lib/channels/pos-entrada";

/** Every read finds nothing and every write succeeds. */
const empty: unknown = new Proxy(() => undefined, {
  get: (_t, k) =>
    k === "then" ? (ok: (v: unknown) => unknown) => ok({ data: null, error: null, count: 0 }) : () => empty,
});

const entry = (texto: string) => ({
  organizationId: "org",
  contactId: "ana",
  conversationId: "conv-1",
  messageId: "msg-1",
  texto,
  requestId: "r",
  origem: "test",
});

describe("ingestion", () => {
  it("records the doubt for a person to decide", async () => {
    await aplicarEfeitosPosEntrada(empty as never, entry("maybe stop") as never).catch(() => {});
    expect(open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ conversationId: "conv-1" }));
  });

  it("records nothing for an ordinary message", async () => {
    open.mockClear();
    await aplicarEfeitosPosEntrada(empty as never, entry("hello") as never).catch(() => {});
    expect(open).not.toHaveBeenCalled();
  });
});
