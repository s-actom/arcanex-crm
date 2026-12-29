import { afterEach, describe, expect, it, vi } from "vitest";

import { marcaDoLidComprovado } from "@/lib/channels/remetente-comprovado";
import { logger } from "@/lib/logger";
import { cenario, ctxDoTurno, haMinutos, mensagemRecebida, type Cenario } from "@/tests/helpers/conversa-falsa";

import { telefoneComprovado, VALIDADE_DA_IDENTIDADE_MS } from "./identidade-comprovada";

const FICHA = "+5511999998888";
const ler = (dados: Cenario, extra = {}) => telefoneComprovado(ctxDoTurno(dados, extra));
const um = (extra: Record<string, unknown> = {}) => cenario(FICHA, [mensagemRecebida(FICHA, extra)]);

describe("telefoneComprovado", () => {
  it("returns the proven number of the last inbound message", async () => {
    expect(await ler(um())).toBe(FICHA);
  });

  it("accepts the Brazilian ninth digit variant of the contact's phone", async () => {
    expect(await ler(cenario(FICHA, [mensagemRecebida("+551199998888")]))).toBe("+551199998888");
  });

  it("the same number with and without the ninth digit is no conflict", async () => {
    const LID = "100000000000001";
    const com = (id: string, numero: string, lid: string, minutos: number) =>
      mensagemRecebida(null, {
        id,
        metadata: { remetente_comprovado: numero, remetente_lid_comprovado: lid },
        channel_session_id: "s-1",
        sent_at: haMinutos(minutos),
        created_at: haMinutos(minutos),
      });
    const dados = (antigo: ReturnType<typeof com>): Cenario => ({
      ...cenario(FICHA, [com("new", FICHA, LID, 1), antigo]),
      channel_sessions: [
        { id: "s-1", organization_id: "org-1", provider: "waha", waha_session_name: null },
      ],
    });
    expect(await ler(dados(com("old", "+551199998888", LID, 60)))).toBe(FICHA);
    // And the other spelling under another LID is still that number.
    expect(await ler(dados(com("old", "+551199998888", "200000000000002", 60)))).toBeNull();
  });

  it("refuses when the last message has no mark, even with a marked earlier one", async () => {
    const dados = cenario(FICHA, [
      mensagemRecebida(FICHA, { id: "a", sent_at: haMinutos(10), created_at: haMinutos(10) }),
      mensagemRecebida(null, { id: "b" }),
    ]);
    expect(await ler(dados)).toBeNull();
  });

  it("ignores reactions and outbound messages", async () => {
    const antes = { sent_at: haMinutos(10), created_at: haMinutos(10) };
    const dados = cenario(FICHA, [
      mensagemRecebida(FICHA, { id: "a", ...antes }),
      mensagemRecebida(null, { id: "b", type: "reaction" }),
      mensagemRecebida(null, { id: "c", direction: "outbound" }),
    ]);
    expect(await ler(dados)).toBe(FICHA);
  });

  it("refuses a message older than 24 hours, by the older of its two dates", async () => {
    expect(VALIDADE_DA_IDENTIDADE_MS).toBe(24 * 60 * 60 * 1000);
    expect(await ler(um({ sent_at: haMinutos(24 * 60 + 1) }))).toBeNull();
    expect(await ler(um({ created_at: haMinutos(24 * 60 + 1) }))).toBeNull();
    expect(await ler(um({ sent_at: haMinutos(23 * 60), created_at: haMinutos(23 * 60) }))).toBe(FICHA);
    expect(await ler(um({ sent_at: "not a date" }))).toBeNull();
  });

  it.each([
    ["another contact", um({ contact_id: "contato-2" })],
    ["another conversation", um({ conversation_id: "conversa-2" })],
    ["another organization", um({ organization_id: "org-2" })],
    ["a group", { ...um(), conversations: [{ ...um().conversations[0], is_group: true }] }],
    ["a conversation of another contact", { ...um(), conversations: [{ ...um().conversations[0], contact_id: "contato-2" }] }],
    ["a number other than the contact's phone", cenario("+351912345678", [mensagemRecebida(FICHA)])],
    ["a contact without phone", cenario(null, [mensagemRecebida(FICHA)])],
  ])("refuses %s", async (_nome, dados) => {
    expect(await ler(dados as Cenario)).toBeNull();
  });

  it.each(["messages", "conversations", "contacts"])("has no identity when reading %s fails", async (falha) => {
    expect(await ler({ ...um(), falha })).toBeNull();
  });

  it("has no identity when the read throws", async () => {
    const supabase = { from: () => { throw new Error("boom"); } };
    expect(await ler(um(), { supabase })).toBeNull();
  });

  it("needs the contact and the conversation of the turn", async () => {
    expect(await ler(um(), { contatoDoTurno: undefined })).toBeNull();
    expect(await ler(um(), { conversaDaIdentidade: undefined })).toBeNull();
    // The routing conversation is not the identity conversation.
    expect(await ler(um(), { conversaDaIdentidade: undefined, conversaDoTurno: "conversa-1" })).toBeNull();
  });
});

describe("telefoneComprovado: arrival order and date of the message", () => {
  const msg = (id: string, numero: string | null, enviada: number, chegada: number) =>
    mensagemRecebida(numero, { id, sent_at: haMinutos(enviada), created_at: haMinutos(chegada) });

  it("the last message is the last to arrive, whatever the channel says it was sent", async () => {
    expect(await ler(cenario(FICHA, [msg("z", null, 1, 20), msg("a", FICHA, 30, 2)]))).toBe(FICHA);
    expect(await ler(cenario(FICHA, [msg("z", FICHA, 1, 20), msg("a", null, 30, 2)]))).toBeNull();
  });

  it("an old proof is refused when either date is old", async () => {
    expect(await ler(cenario(FICHA, [msg("a", FICHA, 24 * 60 + 1, 1)]))).toBeNull();
    expect(await ler(cenario(FICHA, [msg("a", FICHA, 1, 24 * 60 + 1)]))).toBeNull();
  });
});

describe("telefoneComprovado: rows of another organization", () => {
  const deOutra = <T extends Record<string, unknown>>(linha: T) => ({ ...linha, organization_id: "org-2" });

  it("does not read the conversation", async () => {
    const dados = um();
    expect(await ler({ ...dados, conversations: dados.conversations.map(deOutra) })).toBeNull();
  });

  it("does not read the contact record", async () => {
    const dados = um();
    expect(await ler({ ...dados, contacts: dados.contacts.map(deOutra) })).toBeNull();
  });
});

describe("telefoneComprovado: what gets logged", () => {
  const LID = "100000000000001";
  const porLid = (): Cenario => ({
    ...cenario(FICHA, [
      mensagemRecebida(null, {
        metadata: { ...marcaDoLidComprovado(LID, true), remetente_comprovado: FICHA },
        channel_session_id: "s-1",
      }),
    ]),
    channel_sessions: [
      { id: "s-1", organization_id: "org-1", provider: "waha", waha_session_name: "loja" },
    ],
  });
  const waha = (resposta: () => Promise<Response>) => {
    vi.stubEnv("WAHA_API_BASE_URL", "http://waha.test");
    vi.stubEnv("WAHA_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(resposta));
  };
  const aviso = () => vi.spyOn(logger, "warn").mockImplementation(() => {});
  const registado = (motivo: string) => [
    ["[external-db.identidade] sem identificador do cliente", { motivo, organizationId: "org-1" }],
  ];

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(["messages", "conversations", "contacts", "channel_sessions"])(
    "a database error reading %s, with no number, LID or content",
    async (falha) => {
      const warn = aviso();
      waha(async () => new Response(JSON.stringify({ pn: "5511999998888@c.us" })));
      expect(await ler({ ...porLid(), falha })).toBeNull();
      expect(warn.mock.calls).toEqual(registado("erro_de_base"));
    },
  );

  it("an exception", async () => {
    const warn = aviso();
    expect(await ler(um(), { supabase: { from: () => { throw new Error(FICHA); } } })).toBeNull();
    expect(warn.mock.calls).toEqual(registado("excecao"));
  });

  it.each([
    ["unreachable", () => Promise.reject(new TypeError("fetch failed"))],
    ["failing", async () => new Response("{}", { status: 502 })],
    ["without a translation", async () => new Response(JSON.stringify({ pn: null }))],
  ])("nothing for WAHA %s: the delivery's number stands", async (_nome, resposta) => {
    const warn = aviso();
    waha(resposta);
    expect(await ler(porLid())).toBe(FICHA);
    expect(warn).not.toHaveBeenCalled();
  });
});
