/**
 * `messages.metadata.remetente_comprovado` is stored on inbound messages only
 * when the channel itself proves the sender's phone.
 */
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleInboundWebhook } from "@/lib/channels/inbound";
import { ingestMetaInbound } from "@/lib/channels/meta/ingest";
import { retomarEntregasDaMeta } from "@/lib/channels/meta/retomar-entregas";
import {
  CHAVE_DO_LID_COMPROVADO,
  CHAVE_DO_REMETENTE_COMPROVADO,
  lerLidComprovado,
  marcaDoLidComprovado,
  lerRemetenteComprovado,
  marcaDoRemetenteComprovado,
} from "@/lib/channels/remetente-comprovado";
import { reprocessarArquivoDeWebhooks } from "@/lib/channels/reprocessar-arquivo-de-webhook";
import { reprocessarTransitoriasDoParceiro } from "@/lib/channels/reprocessar-transitoria-do-parceiro";
import { ingerirSmsRecebido } from "@/lib/channels/sms/ingest";
import { ingerirMensagemDoChat } from "@/lib/channels/webchat/ingest";
import { ingestZernioInbound } from "@/lib/channels/zernio/ingest";
import { dispatchWahaEvent } from "@/lib/waha/ingest";

const banco = vi.hoisted(() => {
  process.env.WAHA_HMAC_SECRET = "segredo-de-teste-com-mais-de-trinta-e-dois-caracteres";
  process.env.DATAFY_ENABLED = "true";
  const estado = {
    linhas: {} as Record<string, unknown>,
    inseridas: [] as Array<Record<string, unknown>>,
  };

  function admin() {
    const from = (tabela: string) => {
      let inserida = false;
      const resposta = (varias: boolean) => {
        if (tabela === "efeitos_da_entrada") {
          return { data: null, error: { code: "42P01", message: "relation does not exist" } };
        }
        if (inserida) return { data: varias ? [{ id: "linha-1" }] : { id: "linha-1" }, error: null };
        const linha = estado.linhas[tabela] ?? null;
        if (varias) return { data: linha ? [linha] : [], error: null };
        return { data: linha, error: null };
      };
      const consulta: Record<string, unknown> = new Proxy(
        {},
        {
          get(_alvo, nome) {
            if (nome === "maybeSingle" || nome === "single") return async () => resposta(false);
            if (nome === "then") {
              return (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
                Promise.resolve(resposta(true)).then(ok, falha);
            }
            return (valor?: unknown) => {
              if (nome === "insert") {
                inserida = true;
                if (tabela === "messages") {
                  estado.inseridas.push(...[valor].flat().map((v) => v as Record<string, unknown>));
                }
              }
              return consulta;
            };
          },
        },
      );
      return consulta;
    };
    const rpc = async (nome: string) => ({
      data: nome === "fn_upsert_wa_contact" ? "contact-1" : nome === "fn_upsert_wa_conversation" ? "conv-1" : null,
      error: null,
    });
    return { from, rpc };
  }

  return { estado, admin };
});

vi.mock("@/lib/channels/meta/session", async (original) => ({
  ...(await original<typeof import("@/lib/channels/meta/session")>()),
  metaSessionByWebhookToken: vi.fn(async () => ({
    id: "session-1",
    organizationId: "org-1",
    wabaId: "WABA1",
    phoneNumberId: "PN1",
  })),
}));
vi.mock("@/lib/channels/meta/app", () => ({
  appDaMeta: vi.fn(async () => ({ appSecret: "segredo-da-app-de-teste", verifyToken: "t" })),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco.admin() }));
vi.mock("@/lib/channels/pos-entrada", async (original) => ({
  ...(await original<typeof import("@/lib/channels/pos-entrada")>()),
  aplicarEfeitosPosEntrada: vi.fn(async () => undefined),
}));
vi.mock("@/lib/channels/contato-por-telefone", async (original) => ({
  ...(await original<typeof import("@/lib/channels/contato-por-telefone")>()),
  encontrarContatoPorTelefone: vi.fn(async () => ({ id: "contact-1", phone_number: "+351911111111" })),
}));
vi.mock("@/lib/channels/graph-parceiro/session", async (original) => ({
  ...(await original<typeof import("@/lib/channels/graph-parceiro/session")>()),
  graphPartnerRefsDaSessao: vi.fn(async () => ({ phoneNumberId: "PN1", wabaId: null })),
}));

const admin = () => banco.admin() as unknown as SupabaseClient;
const marcas = () =>
  banco.estado.inseridas.map((m) => lerRemetenteComprovado(m.metadata));
/** The message was stored, and it carries neither of the two marks. */
const gravadaSemMarca = () => {
  expect(banco.estado.inseridas.length).toBeGreaterThan(0);
  for (const m of banco.estado.inseridas) {
    expect(m.metadata ?? {}).not.toHaveProperty(CHAVE_DO_REMETENTE_COMPROVADO);
    expect(m.metadata ?? {}).not.toHaveProperty(CHAVE_DO_LID_COMPROVADO);
  }
};
const hmac = (algoritmo: "sha256" | "sha512", segredo: string, texto: string) =>
  createHmac(algoritmo, segredo).update(texto, "utf8").digest("hex");

const SEGREDO_WAHA = "segredo-de-teste-com-mais-de-trinta-e-dois-caracteres";
const sessaoWaha = {
  id: "session-1",
  organization_id: "org-1",
  waha_session_name: "loja",
  webhook_secret_encrypted: null,
  status: "WORKING",
  is_warmup_complete: true,
  warmup_started_at: null,
};

beforeEach(() => {
  banco.estado.linhas = { channel_sessions: sessaoWaha };
  banco.estado.inseridas = [];
});

describe("reader and fragment", () => {
  it("accepts a plausible E.164 number from a signed delivery", () => {
    expect(marcaDoRemetenteComprovado("+351912345678", true)).toEqual({
      [CHAVE_DO_REMETENTE_COMPROVADO]: "+351912345678",
    });
    expect(lerRemetenteComprovado({ remetente_comprovado: "+351912345678" })).toBe("+351912345678");
  });

  it("gives nothing for unsigned deliveries or implausible numbers", () => {
    expect(marcaDoRemetenteComprovado("+351912345678", false)).toEqual({});
    for (const ruim of [null, undefined, "", "351912345678", "+1234567", "+1234567890123456", "+0351912345678", "+35191abc5678"]) {
      expect(marcaDoRemetenteComprovado(ruim, true)).toEqual({});
    }
  });

  it("rejects invalid stored values", () => {
    for (const ruim of [null, undefined, "texto", [], {}, { remetente_comprovado: 351912345678 }, { remetente_comprovado: "912345678" }, { remetente_comprovado: "+351 912 345 678" }, { remetente_comprovado: " +351912345678" }]) {
      expect(lerRemetenteComprovado(ruim)).toBeNull();
    }
  });
});

const eventoWaha = (
  from: string,
  extra: Record<string, unknown> = {},
  topo: Record<string, unknown> = { engine: "NOWEB" },
) => ({
  event: "message",
  session: "loja",
  ...topo,
  payload: { id: "false_x_ABC", from, fromMe: false, body: "ola", ...extra },
});
const LID = "100000000000001@lid";
const chave = (key: Record<string, unknown>) => ({ _data: { key } });
const lids = () => banco.estado.inseridas.map((m) => lerLidComprovado(m.metadata));

describe("WAHA", () => {
  const entregar = (
    from: string,
    assinada: boolean | undefined,
    extra?: Record<string, unknown>,
    topo?: Record<string, unknown>,
  ) => dispatchWahaEvent(admin(), sessaoWaha, eventoWaha(from, extra, topo), "req-1", assinada);

  it("stores the number of a signed @c.us delivery", async () => {
    await entregar("351912345678@c.us", true);
    expect(marcas()).toEqual(["+351912345678"]);
    expect(lids()).toEqual([null]);
  });

  it("stores the LID and the number the event carries in remoteJidAlt for a signed @lid delivery", async () => {
    await entregar(
      LID,
      true,
      chave({ remoteJidAlt: "351912345678@s.whatsapp.net", participantAlt: "351933333333@c.us" }),
    );
    expect(marcas()).toEqual(["+351912345678"]);
    expect(lids()).toEqual(["100000000000001"]);
  });

  it("stores only the LID mark for @lid without a number in the event", async () => {
    await entregar(LID, true);
    expect(marcas()).toEqual([null]);
    expect(lids()).toEqual(["100000000000001"]);
  });

  it.each([
    "1234567@c.us",
    "351912345678@lid",
    "123456789-111@g.us",
    "text@c.us",
    "351912345678",
    "351912345678:12@s.whatsapp.net",
    "351 912 345 678@s.whatsapp.net",
    " 351912345678@c.us",
    "35191234567a@c.us",
    "+351912345678@c.us",
    "351912345678@x@c.us",
    "351912345678@c.us@c.us",
    "0351912345678@s.whatsapp.net",
  ])("takes no number from remoteJidAlt %s", async (remoteJidAlt) => {
    await entregar(LID, true, chave({ remoteJidAlt }));
    expect(marcas()).toEqual([null]);
    expect(lids()).toEqual(["100000000000001"]);
  });

  it("never takes the number from participantAlt", async () => {
    await entregar(LID, true, chave({ participantAlt: "351933333333@c.us" }));
    expect(marcas()).toEqual([null]);
    expect(lids()).toEqual(["100000000000001"]);
  });

  it("stores the LID that remoteJidAlt carries on a delivery by number", async () => {
    await entregar("351912345678@c.us", true, chave({ remoteJidAlt: LID }));
    expect(marcas()).toEqual(["+351912345678"]);
    expect(lids()).toEqual(["100000000000001"]);
  });

  it("stores only the number when the remoteJidAlt LID is not one", async () => {
    await entregar("351912345678@c.us", true, chave({ remoteJidAlt: "abc@lid" }));
    expect(marcas()).toEqual(["+351912345678"]);
    expect(lids()).toEqual([null]);
  });

  describe.each(["351912345678@c.us", LID])("from %s", (from) => {
    const alt = from === LID ? "351912345678@c.us" : LID;

    it.each([
      ["WEBJS", { engine: "WEBJS" }],
      ["GOWS", { engine: "GOWS" }],
      ["WPP", { engine: "WPP" }],
      ["absent", {}],
    ])("stores no mark with engine %s", async (_nome, topo) => {
      await entregar(from, true, chave({ remoteJidAlt: alt }), topo);
      gravadaSemMarca();
    });

    it("stores no mark when the key says the message is from this side", async () => {
      await entregar(from, true, chave({ remoteJidAlt: alt, fromMe: true }));
      gravadaSemMarca();
    });

    it("stores no mark when the payload says the message is from this side", async () => {
      await entregar(from, true, { fromMe: true, to: from, ...chave({ remoteJidAlt: alt }) });
      for (const m of banco.estado.inseridas) {
        expect(m.metadata ?? {}).not.toHaveProperty(CHAVE_DO_REMETENTE_COMPROVADO);
        expect(m.metadata ?? {}).not.toHaveProperty(CHAVE_DO_LID_COMPROVADO);
      }
    });

    it("stores no mark when a direct chat names a participant", async () => {
      await entregar(from, true, chave({ remoteJidAlt: alt, participant: "351933333333@c.us" }));
      gravadaSemMarca();
    });
  });

  it.each([false, undefined])("stores no mark for an unsigned @lid delivery with a number (%s)", async (assinada) => {
    await entregar(LID, assinada, chave({ remoteJidAlt: "351912345678@s.whatsapp.net" }));
    gravadaSemMarca();
  });

  it("stores nothing when the delivery is not signed, also by default", async () => {
    await entregar("351912345678@c.us", false);
    await entregar("351912345678@c.us", undefined);
    await entregar(LID, undefined);
    expect(banco.estado.inseridas).toHaveLength(3);
    gravadaSemMarca();
  });

  it.each(["351912345678@c.us", LID])("stores a group message without any mark (participant %s)", async (participant) => {
    banco.estado.linhas.channel_session_groups = {
      id: "grupo-1",
      subject: "Equipa",
      contact_id: "contact-1",
      conversation_id: "conv-1",
      ia_responde: false,
    };
    await entregar("123456789-111@g.us", true, { participant });
    gravadaSemMarca();
  });

  it("discards a message of a group that is not switched on", async () => {
    await entregar("123456789-111@g.us", true, { participant: "351912345678@c.us" });
    expect(banco.estado.inseridas).toEqual([]);
  });

  it.each(["global", "token"])("the %s route passes the HMAC result on", async (rota) => {
    const { POST } =
      rota === "global"
        ? await import("@/app/api/v1/webhooks/waha/route")
        : await import("@/app/api/v1/webhooks/waha/[token]/route");
    const corpo = JSON.stringify(eventoWaha("351912345678@c.us"));
    for (const assinada of [true, false]) {
      const req = new NextRequest("http://waha.local/api/v1/webhooks/waha", {
        method: "POST",
        body: corpo,
        headers: assinada ? { "x-webhook-hmac": hmac("sha512", SEGREDO_WAHA, corpo) } : {},
      });
      const res = await (POST as (r: NextRequest, c: unknown) => Promise<Response>)(req, {
        params: Promise.resolve({ token: "tok-12345678" }),
      });
      expect(res.status).toBe(200);
    }
    expect(marcas()).toEqual(["+351912345678", null]);
    banco.estado.inseridas.shift();
    gravadaSemMarca();
  });

  it.each([
    [true, "+351912345678"],
    [false, null],
    [undefined, null],
  ])("archive replay with valid_signature %s", async (valid_signature, esperado) => {
    banco.estado.linhas.webhook_events_log = {
      id: "log-1",
      organization_id: "org-1",
      channel_session_id: "session-1",
      payload_parsed: eventoWaha("351912345678@c.us"),
      attempts: 0,
      error_message: "transitoria: x",
      valid_signature,
    };
    await reprocessarArquivoDeWebhooks(admin() as never, new Date(), "req-1");
    expect(marcas()).toEqual([esperado]);
    if (esperado === null) gravadaSemMarca();
  });

  it.each([
    [true, "+351912345678", "100000000000001"],
    [false, null, null],
    [undefined, null, null],
  ])("archive replay of an @lid delivery with valid_signature %s", async (valid_signature, numero, lid) => {
    banco.estado.linhas.webhook_events_log = {
      id: "log-1",
      organization_id: "org-1",
      channel_session_id: "session-1",
      payload_parsed: eventoWaha(LID, chave({ remoteJidAlt: "351912345678@s.whatsapp.net" })),
      attempts: 0,
      error_message: "transitoria: x",
      valid_signature,
    };
    await reprocessarArquivoDeWebhooks(admin() as never, new Date(), "req-1");
    expect(marcas()).toEqual([numero]);
    expect(lids()).toEqual([lid]);
  });

  it("archive replay of another engine stores no mark", async () => {
    banco.estado.linhas.webhook_events_log = {
      id: "log-1",
      organization_id: "org-1",
      channel_session_id: "session-1",
      payload_parsed: eventoWaha("351912345678@c.us", {}, { engine: "WEBJS" }),
      attempts: 0,
      error_message: "transitoria: x",
      valid_signature: true,
    };
    await reprocessarArquivoDeWebhooks(admin() as never, new Date(), "req-1");
    gravadaSemMarca();
  });
});

const envelopeMeta = JSON.stringify({
  object: "whatsapp_business_account",
  entry: [
    {
      id: "WABA1",
      changes: [
        {
          field: "messages",
          value: {
            metadata: { phone_number_id: "PN1" },
            messages: [
              { id: "wamid.1", from: "351912345678", timestamp: "1700000000", type: "text", text: { body: "ola" } },
            ],
          },
        },
      ],
    },
  ],
});
const evento = {
  kind: "inbound_message" as const,
  externalId: "wamid.1",
  from: "351912345678",
  phoneNumberId: "PN1",
  wabaId: "WABA1",
  profileName: null,
  type: "text",
  text: "ola",
  media: null,
  sentAt: new Date("2026-01-01T00:00:00Z"),
};

describe("Meta Cloud", () => {
  const ingerir = (entregaAssinada?: boolean) =>
    ingestMetaInbound(
      admin(),
      evento as never,
      { organizationId: "org-1", channelSessionId: "session-1" },
      { entregaAssinada },
    );

  it("stores the event's `from`, not the contact record's phone", async () => {
    await ingerir(true);
    expect(marcas()).toEqual(["+351912345678"]);
  });

  it("stores nothing without proof of signature", async () => {
    await ingerir(undefined);
    gravadaSemMarca();
  });
});

describe("Meta Cloud: route and replay", () => {
  const SEGREDO = "segredo-da-app-de-teste";
  const assinatura = `sha256=${hmac("sha256", SEGREDO, envelopeMeta)}`;

  it.each([
    ["signed", assinatura, 200],
    ["with an invalid signature", "sha256=00", 401],
    ["without a signature", null, 401],
  ])("a delivery %s", async (_nome, cabecalho, status) => {
    const { POST } = await import("@/app/api/v1/webhooks/meta/[token]/route");
    const res = await POST(
      new NextRequest("http://meta.local/api/v1/webhooks/meta/tok", {
        method: "POST",
        body: envelopeMeta,
        headers: cabecalho ? { "x-hub-signature-256": cabecalho } : {},
      }),
      { params: Promise.resolve({ token: "tok-12345678" }) },
    );
    expect(res.status).toBe(status);
    expect(marcas()).toEqual(status === 200 ? ["+351912345678"] : []);
  });

  /** The archive applies the filters of the read, so only rows marked as signed come back. */
  function comArquivo(validSignature: boolean | null) {
    const linha = {
      id: "log-1",
      organization_id: "org-1",
      channel_session_id: "session-1",
      provider: "meta_cloud",
      status: "received",
      valid_signature: validSignature,
      raw_body: envelopeMeta,
      attempts: 0,
      received_at: new Date(Date.now() - 10 * 60_000).toISOString(),
    };
    const base = banco.admin();
    const arquivo = () => {
      const filtros: Array<[string, unknown]> = [];
      let gravou = false;
      const q: Record<string, unknown> = {};
      for (const nome of ["select", "lt", "order", "limit"]) q[nome] = () => q;
      q.update = () => ((gravou = true), q);
      q.eq = (c: string, v: unknown) => (filtros.push([c, v]), q);
      q.then = (ok: (v: unknown) => unknown) =>
        ok({
          data: gravou || filtros.every(([c, v]) => (linha as Record<string, unknown>)[c] === v) ? [linha] : [],
          error: null,
        });
      return q;
    };
    return { ...base, from: (t: string) => (t === "webhook_events_log" ? arquivo() : base.from(t)) };
  }

  it.each([
    [true, 1],
    [false, 0],
    [null, 0],
  ])("replay of a row with valid_signature %s", async (valid_signature, gravadas) => {
    banco.estado.linhas = { channel_sessions: { id: "session-1", organization_id: "org-1", meta_waba_id: "WABA1" } };
    await retomarEntregasDaMeta(comArquivo(valid_signature) as never, new Date());
    expect(marcas()).toEqual(gravadas ? ["+351912345678"] : []);
  });
});

describe("Datafy", () => {
  const segredo = "whsec_segredo-de-teste-com-mais-de-trinta-e-dois-caracteres";
  const sessao = { id: "session-1", organization_id: "org-1", provider: "datafy" };
  const entregar = (assinatura: string) =>
    handleInboundWebhook(admin(), {
      session: sessao as never,
      rawBody: envelopeMeta,
      headers: new Headers({ "x-datafy-signature-256": assinatura, "x-datafy-timestamp": agora() }),
      secret: segredo,
    });
  let instante = "";
  const agora = () => instante;
  beforeEach(() => {
    instante = String(Math.floor(Date.now() / 1000));
  });

  it("stores the number of a signed delivery", async () => {
    const r = await entregar(`sha256=${hmac("sha256", segredo, `${instante}.${envelopeMeta}`)}`);
    expect(r.ok).toBe(true);
    expect(marcas()).toEqual(["+351912345678"]);
  });

  it("refuses an invalid signature", async () => {
    const r = await entregar("sha256=00");
    expect(r.ok).toBe(false);
    expect(banco.estado.inseridas).toEqual([]);
  });

  it.each([
    [true, "+351912345678"],
    [null, null],
  ])("transient replay with valid_signature %s", async (valid_signature, esperado) => {
    banco.estado.linhas = {
      channel_sessions: sessao,
      webhook_events_log: {
        id: "log-1",
        organization_id: "org-1",
        channel_session_id: "session-1",
        raw_body: envelopeMeta,
        attempts: 0,
        valid_signature,
      },
    };
    await reprocessarTransitoriasDoParceiro(admin() as never, new Date());
    expect(marcas()).toEqual([esperado]);
    if (esperado === null) gravadaSemMarca();
  });
});

describe("Zernio", () => {
  const corpo = (sender: Record<string, unknown>) => ({
    event: "message.received",
    message: {
      id: "m1",
      conversationId: "c1",
      platform: "whatsapp",
      platformMessageId: "wamid.z1",
      direction: "incoming",
      text: "ola",
      sender,
    },
    account: { id: "acc-1" },
  });
  const ingerir = (sender: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    ingestZernioInbound(admin(), {
      organizationId: "org-1",
      channelSessionId: "session-1",
      payload: corpo(sender),
      entregaAssinada: true,
      ...extra,
    });

  it("stores the event's phone on a signed WhatsApp delivery", async () => {
    const segredo = "segredo-de-teste-com-mais-de-trinta-e-dois-caracteres";
    const rawBody = JSON.stringify(corpo({ phoneNumber: "+351912345678" }));
    const r = await handleInboundWebhook(admin(), {
      session: { id: "session-1", organization_id: "org-1", provider: "zernio" } as never,
      rawBody,
      headers: new Headers({ "x-zernio-signature": hmac("sha256", segredo, rawBody) }),
      secret: segredo,
    });
    expect(r.ok).toBe(true);
    expect(marcas()).toEqual(["+351912345678"]);
  });

  it("stores nothing with only an id or username", async () => {
    await ingerir({ businessScopedUserId: "PT.1", whatsappUsername: "maria" });
    gravadaSemMarca();
  });

  it("stores nothing on social channels", async () => {
    await ingerir(
      { phoneNumber: "+351912345678" },
      {
        socialMessage: {
          direction: "inbound",
          kind: "message",
          platform: "instagram",
          participantId: "p1",
          conversationId: "c1",
          externalId: "ig1",
          text: "ola",
          attachments: [],
          identity: { phone: "+351912345678", bsuid: null, username: null, displayName: null, anchor: { kind: "phone", value: "+351912345678" } },
        },
      },
    );
    gravadaSemMarca();
  });
});

describe("the LID mark", () => {
  it("builds and reads digits only", () => {
    expect(marcaDoLidComprovado("100000000000001", true)).toEqual({ [CHAVE_DO_LID_COMPROVADO]: "100000000000001" });
    expect(marcaDoLidComprovado("100000000000001", false)).toEqual({});
    for (const ruim of [null, "", "+351912345678", "100000000000001@lid", "1234", "12a456789"]) {
      expect(marcaDoLidComprovado(ruim, true)).toEqual({});
      expect(lerLidComprovado({ [CHAVE_DO_LID_COMPROVADO]: ruim })).toBeNull();
    }
    expect(lerLidComprovado({ [CHAVE_DO_LID_COMPROVADO]: 100000000000001 })).toBeNull();
  });
});

describe("channels that never prove a sender", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("SMS", async () => {
    await ingerirSmsRecebido(admin(), {
      organizationId: "org-1",
      channelSessionId: "session-1",
      sms: {
        externalId: "SM1",
        contaId: "AC1",
        de: "+351912345678",
        para: "+351900000000",
        texto: '{"remetente_comprovado":"+351912345678"}',
        quantidadeDeMidias: 0,
        midias: [],
        remetente_comprovado: "+351912345678",
      } as never,
    });
    gravadaSemMarca();
  });

  it("Telegram, through the webhook entry", async () => {
    banco.estado.linhas = { channel_sessions: { id: "session-1", provider: "telegram", telegram_bot_id: "777" } };
    const r = await handleInboundWebhook(admin(), {
      session: { id: "session-1", organization_id: "org-1", provider: "telegram" } as never,
      rawBody: JSON.stringify({
        update_id: 1,
        remetente_comprovado: "+351912345678",
        message: {
          message_id: 15,
          date: 1_767_000_000,
          chat: { id: 5551, type: "private" },
          from: { id: 42, is_bot: false, first_name: "Ana" },
          text: "+351912345678",
        },
      }),
      headers: new Headers({ "x-telegram-bot-api-secret-token": "segredo-do-robo-com-mais-de-trinta-e-dois-caracteres" }),
      secret: "segredo-do-robo-com-mais-de-trinta-e-dois-caracteres",
    });
    expect(r.ok).toBe(true);
    gravadaSemMarca();
  });

  it("web chat", async () => {
    await ingerirMensagemDoChat(admin(), {
      organizationId: "org-1",
      channelSessionId: "session-1",
      visitanteId: "v1",
      mensagemId: "w1",
      texto: "ola",
      agora: new Date(),
      contato: { telefone: "+351912345678" },
      aceite: { versao: "v1", em: "2026-01-01T00:00:00Z" },
      remetente_comprovado: "+351912345678",
    } as never);
    gravadaSemMarca();
  });
});
