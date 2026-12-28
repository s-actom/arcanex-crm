/**
 * A delivery the CRM refused or never finished is only in the raw webhook log: erasure empties it, so access hands over
 * what the person wrote in it. The same body may carry other people (a batch, a group, a quoted reply): their text
 * stays out.
 */
import { describe, expect, it, vi } from "vitest";

import { copiaDoTitular } from "@/lib/lgpd/copia-do-titular";
import { lerEntrega, reconhecerTitular } from "@/lib/lgpd/entregas-por-tratar";
import { collectExportData } from "@/lib/lgpd/export-collector";

const banco = vi.hoisted(() => ({ entregas: [] as Record<string, unknown>[], pedidos: [] as string[][] }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.test" } }));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: async () => ({ valor: "" }) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
/** Answers every table with nothing, except the record, its extra number and the raw log; keeps what the log was asked. */
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async () => ({ data: null, error: null }),
    from: (tabela: string) => {
      const pedido: string[] = [];
      let fatia: [number, number] | null = null;
      const lista = () => {
        if (tabela === "organizations") return [{ legal_name: "Org", display_name: "Org", country: null, timezone: "America/Sao_Paulo" }];
        if (tabela === "contacts") return [{ id: "c1", name: "Ana", phone_number: "+5511999998888", wa_lid: "881234567890123", custom_fields: {}, consent: {}, tags: [] }];
        if (tabela === "contact_phones") return [{ phone_number: "+5511987654321", wa_lid: null, created_at: "2026-10-02T10:00:00Z" }];
        if (tabela !== "webhook_events_log") return [];
        banco.pedidos.push(pedido);
        return banco.entregas.slice(fatia?.[0], (fatia?.[1] ?? Infinity) + 1);
      };
      const q: unknown = new Proxy({}, {
        get: (_, nome: string) => {
          if (nome === "then") return (ok: (v: unknown) => unknown) => Promise.resolve({ data: lista(), error: null, count: 0 }).then(ok);
          if (nome === "maybeSingle" || nome === "single") return async () => ({ data: lista()[0] ?? null, error: null });
          return (...args: unknown[]) => {
            if (nome === "range") fatia = args as [number, number];
            else if (nome !== "select") pedido.push(`${nome} ${args.map((a) => JSON.stringify(a)).join(" ")}`);
            return q;
          };
        },
      });
      return q;
    },
  }),
}));

const titular = reconhecerTitular(["+5511987654321"], ["881234567890123"])!;
const outra = "5521911112222@c.us";
const waha = (payload: Record<string, unknown>) => ({ id: "evt", event: "message", session: "s", me: { id: "5511333344445@c.us" }, payload });

describe("what the person wrote in a raw delivery", () => {
  it("a private message, whichever way the number is written", () => {
    for (const from of ["5511987654321@c.us", "551187654321@c.us", "5511987654321@s.whatsapp.net", "881234567890123@lid"]) {
      expect(lerEntrega(waha({ id: `false_${from}_3EB0`, from, body: "quero remarcar" }), titular)).toEqual(["quero remarcar"]);
    }
  });

  it("a hidden sender whose number only comes in the key", () => {
    const payload = { from: "990000000000009@lid", body: "sou eu", _data: { key: { remoteJidAlt: "5511987654321@s.whatsapp.net" } } };
    expect(lerEntrega(waha(payload), titular)).toEqual(["sou eu"]);
  });

  it("a group message: hers goes, another member's does not, not even when it answers or quotes her", () => {
    const grupo = "120363000000000001@g.us";
    expect(lerEntrega(waha({ from: grupo, participant: "5511987654321@c.us", body: "eu no grupo" }), titular)).toEqual(["eu no grupo"]);
    const resposta = {
      from: grupo, participant: outra, body: "resposta de outra pessoa", mentionedIds: ["5511987654321@c.us"],
      replyTo: { participant: "5511987654321@c.us", body: "texto citado" },
    };
    expect(lerEntrega(waha(resposta), titular)).toBeNull();
  });

  it("a batch of the official API: only her messages, captions included", () => {
    const lote = {
      object: "whatsapp_business_account",
      entry: [{ changes: [{ value: {
        metadata: { display_phone_number: "551133334444" },
        contacts: [{ profile: { name: "Ana" }, wa_id: "5511987654321" }, { profile: { name: "Rui" }, wa_id: "5521911112222" }],
        messages: [
          { from: "5511987654321", type: "text", text: { body: "ola" } },
          { from: "5521911112222", type: "text", text: { body: "segredo de outro" } },
          { from: "5511987654321", type: "image", image: { id: "m1", caption: "o comprovativo" } },
        ],
      } }] }],
    };
    expect(lerEntrega(lote, titular)).toEqual(["ola", "o comprovativo"]);
  });

  it("a receipt about a message sent to her is hers, with no text", () => {
    expect(lerEntrega({ entry: [{ changes: [{ value: { statuses: [{ id: "x", status: "read", recipient_id: "5511987654321" }] } }] }] }, titular)).toEqual([]);
    expect(lerEntrega({ From: "+551133334444", To: "+5511987654321", MessageStatus: "delivered", Body: "da empresa" }, titular)).toEqual([]);
    expect(lerEntrega({ From: "+551133334444", To: "+5521911112222", MessageStatus: "delivered" }, titular)).toBeNull();
  });

  it("what others wrote to a line that is her own number is theirs; what the line wrote to her is hers", () => {
    const para = "5511987654321@c.us";
    expect(lerEntrega(waha({ from: outra, to: para, fromMe: false, body: "segredo de outro" }), titular)).toBeNull();
    expect(lerEntrega(waha({ from: outra, to: para, body: "segredo de outro" }), titular)).toBeNull();
    expect(lerEntrega({ From: "+5521911112222", To: "+5511987654321", Body: "segredo de outro" }, titular)).toBeNull();
    const da_linha = "5511333344445@c.us";
    expect(lerEntrega(waha({ from: da_linha, to: para, fromMe: true, body: "a sua marcacao" }), titular)).toEqual(["a sua marcacao"]);
    expect(lerEntrega(waha({ from: da_linha, to: para, body: "pela chave", _data: { key: { fromMe: true } } }), titular)).toEqual(["pela chave"]);
  });

  it("the button or the list line she chose", () => {
    const de = { from: "5511987654321" };
    const interativa = (interactive: unknown) => lerEntrega({ messages: [{ ...de, type: "interactive", interactive }] }, titular);
    expect(interativa({ type: "button_reply", button_reply: { id: "b1", title: "Quero remarcar" } })).toEqual(["Quero remarcar"]);
    expect(interativa({ type: "list_reply", list_reply: { id: "l1", title: "Terca, 10h", description: "texto da empresa" } })).toEqual(["Terca, 10h"]);
    expect(lerEntrega({ messages: [{ ...de, type: "button", button: { payload: "x", text: "Sim" } }] }, titular)).toEqual(["Sim"]);
  });

  it("a partner channel, that names the sender in its own field", () => {
    const parceiro = (phoneNumber: string) => ({
      event: "message.received", conversation: { participantId: "1" },
      message: { direction: "incoming", text: "ola", sender: { phoneNumber, name: "Ana" } },
    });
    expect(lerEntrega(parceiro("+5511987654321"), titular)).toEqual(["ola"]);
    expect(lerEntrega(parceiro("+5521911112222"), titular)).toBeNull();
  });

  it("somebody else's delivery is not hers because the text mentions the number", () => {
    expect(lerEntrega(waha({ from: outra, body: "liga para 5511987654321" }), titular)).toBeNull();
    expect(lerEntrega(waha({ from: "15511987654321@c.us", body: "outro numero" }), titular)).toBeNull();
  });

  it("no number, nobody to look for", () => {
    expect(reconhecerTitular([null], [undefined])).toBeNull();
    expect(reconhecerTitular(["12"], [])).toBeNull();
  });
});

describe("the copy the person receives", () => {
  const recolher = () => collectExportData({ organizationId: "org-1", requestId: "r1", contactId: "c1", externalCustomerId: null });
  it("carries an SMS, whose body is a form and not JSON", async () => {
    const sms = (From: string, Body: string) => ({
      received_at: "2026-10-02T10:00:00Z", provider: "sms", event_type: null, status: "error",
      payload_parsed: null, raw_body: new URLSearchParams({ From, To: "+551133334444", Body }).toString(),
    });
    banco.entregas = [sms("+5511987654321", "cancela & liga"), sms("+5521911112222", "segredo de outro"), { ...sms("", ""), raw_body: null }];
    const copia = copiaDoTitular(await recolher(), "BR") as { registos_ligados?: Record<string, { texts: string[] }[]> };
    expect(copia.registos_ligados?.deliveries_not_processed?.map((l) => l.texts)).toEqual([["cancela & liga"]]);
    expect(JSON.stringify(copia)).not.toContain("From=");
  });

  const recusada = (i: number, from: string) => ({
    received_at: `2026-10-02T10:00:${String(i % 60).padStart(2, "0")}Z`, provider: "waha", event_type: "message", status: "error",
    payload_parsed: waha({ from, body: `texto ${i}` }),
  });

  it("carries her refused deliveries, read to the last page, and nobody else's", async () => {
    banco.entregas = Array.from({ length: 450 }, (_, i) => recusada(i, i === 3 || i === 440 ? "5511987654321@c.us" : outra));
    const copia = copiaDoTitular(await recolher(), "BR") as { registos_ligados?: Record<string, unknown[]> };
    expect(copia.registos_ligados?.deliveries_not_processed).toEqual([
      { channel: "waha", received_at: "2026-10-02T10:00:03Z", event_type: "message", status: "error", texts: ["texto 3"] },
      { channel: "waha", received_at: "2026-10-02T10:00:20Z", event_type: "message", status: "error", texts: ["texto 440"] },
    ]);
  });

  it("asks only for this company, for a messaging channel, and leaves out what was processed or forged", async () => {
    banco.entregas = []; banco.pedidos = [];
    await recolher();
    expect(banco.pedidos).toHaveLength(1);
    expect(banco.pedidos[0]).toEqual(expect.arrayContaining([
      'eq "organization_id" "org-1"', 'not "channel_session_id" "is" null',
      'in "status" ["received","error","dead"]', 'not "valid_signature" "is" false',
    ]));
  });
});
