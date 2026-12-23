/**
 * A PORTA DO SUPABASE — o que é decidido nela, sem banco.
 *
 * A gravação da vaga é `fn_lista_de_espera_ofertar`, provada em Postgres em
 * `tests/invariants/lista-de-espera-encaixe.test.ts`. Aqui fica o que é TypeScript
 * puro: a leitura das janelas falha fechada, e pedir encaixe duas vezes não duplica
 * a pessoa na fila.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: vi.fn() }));
vi.mock("@/lib/atendimento/origem", () => ({ beginServiceAtOrigin: async () => ({ conversation_id: "conv-1" }) }));
vi.mock("@/lib/automation/throttle", () => ({ espacarEnvio: async () => {} }));

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { decideEncaixe } from "@/lib/agenda/lista-de-espera";
import { inscreverNaEspera, lerJanelas, portaSupabase } from "@/lib/agenda/encaixe-supabase";

describe("as janelas da inscrição falham fechado", () => {
  it("lista vazia é qualquer horário", () => {
    expect(lerJanelas([])).toEqual([]);
  });

  it("janela válida passa", () => {
    const janela = { dow: 2, start: "09:00", end: "12:00" };
    expect(lerJanelas([janela])).toEqual([janela]);
  });

  it.each([
    ["chaves erradas", [{ dia: 2, de: "09:00", ate: "12:00" }]],
    ["uma boa e uma ruim", [{ dow: 2, start: "09:00", end: "12:00" }, { dow: 9, start: "x", end: "y" }]],
    ["hora que não é hora", [{ dow: 2, start: "25:00", end: "26:00" }]],
    ["início depois do fim", [{ dow: 2, start: "12:00", end: "09:00" }]],
    ["não é lista", { dow: 2 }],
  ])("%s não vira qualquer horário", (_caso, bruto) => {
    expect(lerJanelas(bruto)).toBeNull();
  });

  it("controle positivo: lista vazia casa num domingo de madrugada, por isso o `null` importa", () => {
    const inicio = new Date("2026-11-08T05:00:00.000Z");
    const decisao = decideEncaixe(
      {
        appointmentId: "v",
        startsAt: inicio,
        endsAt: new Date(inicio.getTime() + 3_600_000),
        ownerUserId: null,
        timeZone: "America/Sao_Paulo",
      },
      { eventTypeId: "t", nome: "T", duracaoMinutos: 60, avisoMinimoMinutos: 0 },
      {
        id: "i",
        contactId: "c",
        eventTypeId: "t",
        ownerUserId: null,
        janelas: lerJanelas([]) ?? [],
        antecedenciaMinimaHoras: 0,
        validoAte: null,
        urgencia: 0,
        createdAt: new Date(0),
      },
      new Date("2026-11-07T05:00:00.000Z"),
    );
    expect(decisao).toEqual({ cabe: true });
  });
});

describe("pedir encaixe", () => {
  const pedido = {
    organizationId: "org-1",
    contactId: "contato-a",
    eventTypeId: "limpeza",
    consentimentoEm: new Date("2026-11-06T10:00:00.000Z"),
    consentimentoOrigem: "tela" as const,
    createdByKind: "user" as const,
  };

  /** O índice único parcial é do banco; aqui basta o que ele devolve. */
  function dublê() {
    const linhas: Array<Record<string, unknown>> = [];
    const leitura = {
      eq: () => leitura,
      in: () => leitura,
      maybeSingle: async () => ({ data: linhas[0] ?? null, error: null }),
    };
    return {
      linhas,
      from: () => ({
        insert: (linha: Record<string, unknown>) => ({
          select: () => ({
            maybeSingle: async () => {
              if (linhas.length > 0) return { data: null, error: { code: "23505", message: "duplicada" } };
              linhas.push({ ...linha, id: "espera-1" });
              return { data: linhas[0], error: null };
            },
          }),
        }),
        select: () => leitura,
      }),
    };
  }

  it("grava o consentimento junto da inscrição", async () => {
    const db = dublê();
    const r = await inscreverNaEspera(db as never, pedido);
    expect(r).toMatchObject({ inscrito: true, jaEstava: false });
    expect(db.linhas[0]).toMatchObject({
      consentimento_em: "2026-11-06T10:00:00.000Z",
      consentimento_origem: "tela",
    });
  });

  it("pedir de novo devolve a MESMA inscrição, sem duplicar a pessoa", async () => {
    const db = dublê();
    await inscreverNaEspera(db as never, pedido);
    const segunda = await inscreverNaEspera(db as never, pedido);
    expect(segunda).toEqual({ inscrito: true, esperaId: "espera-1", jaEstava: true });
    expect(db.linhas).toHaveLength(1);
  });
});

describe("the number's daily cap on the waitlist notice", () => {
  /** `vaga`: what `fn_reservar_envio` answers (`null` = cap full). */
  function banco(vaga: string | null) {
    const devolvidas: unknown[] = [];
    const linhas: Record<string, unknown> = {
      contacts: { id: "contato-a", is_blocked: false, is_anonymized: false, is_personal: false, consent: {}, phone_number: "+5581999990000" },
      channel_sessions: { daily_message_limit: 10 },
    };
    const from = (tabela: string) => {
      let apagar = false;
      const b: Record<string, unknown> = new Proxy(
        {},
        {
          get(_alvo, k) {
            const data = tabela === "conversations" ? [{ channel_session_id: "s1" }] : [];
            if (k === "then") return (ok: (v: unknown) => unknown) => Promise.resolve({ data, count: 0, error: null }).then(ok);
            if (k === "maybeSingle") return async () => ({ data: linhas[tabela] ?? null, error: null });
            if (k === "delete") return () => ((apagar = true), b);
            if (k === "eq") return (c: string, v: unknown) => (apagar && c === "id" && devolvidas.push(v), b);
            return () => b;
          },
        },
      );
      return b;
    };
    return { devolvidas, admin: { from, rpc: async () => ({ data: vaga, error: null }) } as never };
  }
  const avisar = (db: ReturnType<typeof banco>) => portaSupabase(db.admin).avisar("org-1", "contato-a", "vaga livre");

  // Positive control: without it a harness that stops early would pass the cap cases.
  it("with room: the notice leaves and the slot is kept", async () => {
    vi.mocked(sendMessageHandler).mockClear().mockResolvedValueOnce({ id: "m", status: "sent" } as never);
    const db = banco("slot-1");
    expect(await avisar(db)).toBe(true);
    expect(sendMessageHandler).toHaveBeenCalledTimes(1);
    expect(db.devolvidas).toEqual([]);
  });

  it("full: nothing leaves and the caller is told the notice did not go out", async () => {
    vi.mocked(sendMessageHandler).mockClear();
    expect(await avisar(banco(null))).toBe(false);
    expect(sendMessageHandler).not.toHaveBeenCalled();
  });

  it.each(["failed", "throws"])("a send that %s gives the slot back", async (como) => {
    if (como === "failed") vi.mocked(sendMessageHandler).mockResolvedValueOnce({ id: "m", status: "failed" } as never);
    else vi.mocked(sendMessageHandler).mockRejectedValueOnce(new Error("channel down"));
    const db = banco("slot-1");
    expect(await avisar(db)).toBe(false);
    expect(db.devolvidas).toEqual(["slot-1"]);
  });
});
