/** An unreadable exclusion list sends nothing and leaves the recipient to be retried (V22). */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PACING_DEFAULTS, type PacingKnobs } from "@/lib/agent-engine/pacing/defaults";
import type * as Capabilities from "@/lib/channels/capabilities";

const { OFICIAL_DO_TESTE } = vi.hoisted(() => ({ OFICIAL_DO_TESTE: "oficial-do-teste" }));

const mundo = vi.hoisted(() => ({
  knobs: null as unknown as PacingKnobs,
  /** O `pacing_ledger` em memória: o que `recordSend` grava, `loadPacingState` lê. */
  ledger: new Map<string, Date[]>(),
  envios: [] as string[],
  /** O corpo de cada envio, na ordem — os balões da campanha dividida (#3329). */
  corpos: [] as string[],
}));

vi.mock("@/lib/logger", () => ({ logger: { info: () => undefined, warn: () => undefined, error: () => undefined } }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => ({}) }));
// The number's slot lives in the database; these fakes have none, so nothing is taken here.
// The cap across senders is proven in `tests/unit/teto-do-numero-nos-quatro-caminhos.test.ts`.
vi.mock("@/lib/agent-engine/pacing/vaga", () => ({
  reservarVaga: async () => undefined,
  devolverVaga: async () => {},
  devolverLote: async () => {},
  confirmarNoLote: async () => {},
}));
vi.mock("@/lib/agent-engine/pacing/store", () => ({
  loadChannelKnobs: async () => ({ knobs: mundo.knobs, numberActivatedAt: null }),
  loadPacingState: async (_pool: unknown, _org: string, sessionId: string) => {
    const envios = mundo.ledger.get(sessionId) ?? [];
    return { lastSentAt: envios.at(-1) ?? null, sentToday: envios.length, numberActivatedAt: null };
  },
  recordSend: async (_pool: unknown, _org: string, sessionId: string, quando: Date) => {
    mundo.ledger.set(sessionId, [...(mundo.ledger.get(sessionId) ?? []), quando]);
  },
}));
// O número oficial do teste: sem risco de banimento (quem limita é a plataforma),
// como a capability dos canais oficiais declara. Sem nomear provider fora de
// `lib/channels/` — a cerca `lint:channels` não deixa.
vi.mock("@/lib/channels/capabilities", async (original) => {
  const real = await original<typeof Capabilities>();
  return {
    ...real,
    canalTemRiscoDeBanimento: (provider: string | null | undefined) =>
      provider === OFICIAL_DO_TESTE ? false : real.canalTemRiscoDeBanimento(provider),
  };
});
vi.mock("@/lib/atendimento/origem", () => ({
  beginServiceAtOrigin: async (_admin: unknown, _org: string, contato: string, sessionId: string) => ({
    conversation_id: `conv:${contato}:${sessionId}`,
  }),
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({
  sendMessageHandler: async (
    _admin: unknown,
    ctx: { serviceBoundary: { conversation_id: string } },
    input: { body?: string },
  ) => {
    mundo.envios.push(ctx.serviceBoundary.conversation_id);
    mundo.corpos.push(input.body ?? "");
    return { id: `msg-${mundo.envios.length}`, status: "queued" };
  },
}));

import { rodarUmaRodadaDeCampanha } from "@/lib/campanhas/rodada";

type Linha = Record<string, unknown>;

const AGORA = new Date("2026-10-20T14:00:00.000Z"); // terça, 11h em São Paulo

/** PostgREST em memória: só `eq`, `in`, `gte`, `not is null`, `limit`, `update` e `maybeSingle`. */
function fakeAdmin(tabelas: Record<string, Linha[]>) {
  const de = (tabela: string) => {
    const filtros: Array<(l: Linha) => boolean> = [];
    let limite = Infinity;
    let patch: Linha | null = null;
    const resolver = () => {
      const linhas = (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l))).slice(0, limite);
      if (patch) for (const l of linhas) Object.assign(l, patch);
      return { data: linhas, error: null, count: linhas.length };
    };
    const b: Record<string, unknown> = new Proxy(
      {},
      {
        get(_alvo, metodo) {
          switch (metodo) {
            case "then":
              return (ok: (v: unknown) => unknown) => Promise.resolve(resolver()).then(ok);
            case "maybeSingle":
              return async () => ({ data: resolver().data[0] ?? null, error: null });
            case "update":
              return (p: Linha) => ((patch = p), b);
            case "eq":
              return (coluna: string, valor: unknown) => {
                if (coluna === "organizations.status") filtros.push((l) => (l.organizations as Linha).status === valor);
                else filtros.push((l) => l[coluna] === valor);
                return b;
              };
            case "in":
              return (coluna: string, valores: unknown[]) => (filtros.push((l) => valores.includes(l[coluna])), b);
            case "gte":
              return (coluna: string, valor: string) => (filtros.push((l) => String(l[coluna] ?? "") >= valor), b);
            case "not":
              return (coluna: string) => (filtros.push((l) => l[coluna] != null), b);
            case "limit":
              return (n: number) => ((limite = n), b);
            default:
              return () => b;
          }
        },
      },
    );
    return b;
  };
  return { from: de } as never;
}

const campanha = (id: string, principal: string, startedAt: string): Linha => ({
  id,
  organization_id: "org-1",
  channel_session_id: principal,
  name: id,
  message_body: "oi",
  content_version: 1,
  intervalo_segundos: null,
  janela_inicio_hora: null,
  janela_fim_hora: null,
  teto_diario: null,
  teto_horario: null,
  status: "running",
  started_at: startedAt,
  organizations: { status: "active" },
});

const pendente = (id: string, campanhaId: string, contato: string): Linha => ({
  id,
  campaign_id: campanhaId,
  status: "pending",
  sent_at: null,
  contact_id: contato,
  recipient_address: null,
  rendered_body: null,
  contacts: {
    id: contato,
    name: contato,
    display_name: null,
    phone_number: `+55819999${contato.length}0000`,
    is_blocked: false,
    is_personal: false,
    is_anonymized: false,
    consent: null,
  },
});

const canal = (id: string, status: string): Linha => ({
  id,
  organization_id: "org-1",
  status,
  daily_message_limit: null,
});

beforeEach(() => {
  mundo.ledger.clear();
  mundo.envios.length = 0;
  mundo.corpos.length = 0;
});

async function roda(falha: boolean, suprimido: boolean, doubt = false) {
  mundo.knobs = { ...PACING_DEFAULTS, throttleMs: 0, jitterMaxMs: 0 };
  mundo.ledger.clear();
  mundo.envios.length = 0;
  const { hashDoEndereco } = await import("@/lib/campanhas/exclusoes");
  const alvo = pendente("r-a", "camp-a", "ana");
  const tel = (alvo.contacts as { phone_number: string }).phone_number;
  const base = fakeAdmin({
    campaigns: [campanha("camp-a", "principal-a", "2026-10-20T11:00:00.000Z")],
    campaign_recipients: [alvo],
    campaign_channel_sessions: [],
    campaign_suppressions: suprimido ? [{ id: "s1", organization_id: "org-1", recipient_address_hash: hashDoEndereco(tel) }] : [],
    channel_sessions: [canal("principal-a", "WORKING")],
    conversations: [{ id: "conv-1", organization_id: "org-1", contact_id: "ana" }],
    agent_inbox_items: doubt
      ? [{ organization_id: "org-1", kind: "other", ref_kind: "opt_out_review", ref_id: "conv-1", status: "open" }]
      : [],
  }) as unknown as { from: (t: string) => unknown };
  const erro = { data: null, error: { message: "leitura falhou" } };
  const partido: unknown = new Proxy({}, { get: (_a, k) => k === "then" ? (ok: (v: unknown) => unknown) => Promise.resolve(erro).then(ok) : k === "maybeSingle" ? async () => erro : () => partido });
  await rodarUmaRodadaDeCampanha({ from: (t: string) => (falha && t === "campaign_suppressions" ? partido : base.from(t)) } as never, AGORA);
  return { sent: mundo.envios.length, recipient: alvo };
}

describe("campaign exclusion list", () => {
  it("sends to a recipient who is not on it", async () => expect((await roda(false, false)).sent).toBe(1));
  it("does not send to one who is", async () => expect((await roda(false, true)).sent).toBe(0));
  it("sends nothing when it cannot be read, and records the retry", async () => {
    const { sent, recipient } = await roda(true, true);
    expect(sent).toBe(0);
    expect(recipient).toMatchObject({ status: "pending", last_error_code: "exclusoes_indisponiveis" });
    expect(new Date(recipient.next_attempt_at as string).getTime()).toBeGreaterThan(AGORA.getTime());
  });
  it("holds a recipient whose possible opt-out waits for a person", async () => {
    const { sent, recipient } = await roda(false, false, true);
    expect(sent).toBe(0);
    expect(recipient).toMatchObject({ status: "pending", last_error_code: "pedido_de_saida_por_confirmar" });
  });
});
