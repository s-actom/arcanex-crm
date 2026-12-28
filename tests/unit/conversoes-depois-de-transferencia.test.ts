/**
 * A transferred deal (and its after-sale card) is a NEW lead row, and the
 * conversion ledger is keyed by lead. These cases watch that the platform does
 * not receive the same conversion twice because of that.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { conversaoDeVendaHandler } from "@/lib/conversoes/envio.handler";
import { conversaoDeEtapaMetaHandler } from "@/lib/conversoes/etapa-meta.handler";
import { conversaoDeQualificacaoHandler } from "@/lib/conversoes/qualificacao.handler";
import type { EventRow } from "@/lib/event-log/dispatcher";

const mocks = vi.hoisted(() => ({ admin: vi.fn(), enviar: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: async () => "token" }));
vi.mock("@/lib/plataformas-de-anuncio/meta/identidade", () => ({ lerIdentidadeDaMeta: async () => ({}) }));
vi.mock("@/lib/plataformas-de-anuncio/registry", () => ({
  ehPlataformaConhecida: (p: string) => ["google_ads", "meta_ads"].includes(p),
  transporteDe: () => ({ enviar: mocks.enviar, consultar: mocks.enviar }),
}));

const ORG = "org";
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "aaaaaaaa-0000-4000-8000-00000000000b";
const C = "aaaaaaaa-0000-4000-8000-00000000000c";
const STAGE_1 = "bbbbbbbb-0000-4000-8000-000000000001";
const STAGE_2 = "bbbbbbbb-0000-4000-8000-000000000002";
const NOW = new Date().toISOString();

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;

function db() {
  return {
    from(table: string) {
      const filters: [string, unknown][] = [];
      const rows = () =>
        (tables[table] ?? []).filter((r) => filters.every(([k, v]) => r[k] === undefined || r[k] === v));
      const q: Record<string, unknown> = {
        eq: (k: string, v: unknown) => (filters.push([k, v]), q),
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok),
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        upsert: async (value: Row) => {
          const same = (r: Row) => r.lead_id === value.lead_id && r.event_name === value.event_name;
          tables[table] = [...(tables[table] ?? []).filter((r) => !same(r)), { ...(tables[table] ?? []).find(same), ...value }];
          return { error: null };
        },
      };
      for (const k of ["select", "neq", "in", "not", "gte", "or", "order", "limit"]) q[k] = () => q;
      return q;
    },
    rpc: async () => ({ data: "token", error: null }),
  };
}

const card = (id: string, over: Row = {}): Row => ({
  id,
  status: "won",
  value_cents: 65_000,
  currency: "BRL",
  closed_at: NOW,
  contact_id: "contact",
  retomado_de_lead_id: null,
  source_metadata: {},
  ...over,
});
const copyOf = (id: string, origin: string, over: Row = {}) =>
  card(id, { source_metadata: { clonado_de: { lead_id: origin } }, ...over });

const sent = (lead_id: string, event_name: string, platform: string, over: Row = {}): Row => ({
  lead_id,
  event_name,
  platform,
  status: "sent",
  google_action_id: null,
  google_customer_id: null,
  meta_event_name: null,
  ...over,
});

const event = (lead: string, type = "lead.won", stage?: string): EventRow => ({
  id: "evt",
  organization_id: ORG,
  entity_id: lead,
  entity_kind: "crm_lead",
  event_type: type,
  payload: stage ? { to_stage_id: stage } : {},
  metadata: {},
  attempts: 0,
  consumed_by: [],
  created_at: NOW,
});

const platform = (name: "google_ads" | "meta_ads") => {
  tables.contacts = [
    {
      id: "contact",
      phone_number: "5511999999999",
      source_metadata:
        name === "google_ads"
          ? {
              ad_platform: "google_ads",
              ad_source_id: "gclid",
              google_customer_id: "1111111111",
              ad_raw: { click_identifiers: { gclid: "gclid" } },
            }
          : { ad_platform: "meta_ads", ad_source_id: "ctwa" },
    },
  ];
};

beforeEach(() => {
  mocks.enviar.mockReset().mockResolvedValue({ tipo: "ok" });
  mocks.admin.mockReturnValue(db() as never);
  tables = {
    crm_leads: [],
    ad_conversion_dispatches: [],
    crm_stages: [{ id: STAGE_2, is_won: false, is_lost: false }],
    ad_platform_connections: [
      {
        enabled: true,
        google_customer_id: "1111111111",
        google_login_customer_id: null,
        google_conversion_action_id: "101",
        google_refresh_token_encrypted: "x",
        google_api: "data_manager",
        google_purchase_value_mode: "obrigatorio",
        google_send_hashed_phone: false,
        dataset_id: "123456789012345",
        access_token_encrypted: "x",
      },
    ],
  };
});

describe("Google Ads purchase after a transfer and after-sale", () => {
  beforeEach(() => platform("google_ads"));

  it("sends the purchase of the won copy once, never for the lost origin", async () => {
    tables.crm_leads = [card(A, { status: "lost" }), copyOf(B, A)];
    await conversaoDeVendaHandler.handle(event(A, "lead.stage_changed"));
    await conversaoDeVendaHandler.handle(event(B));
    await conversaoDeVendaHandler.handle(event(B, "lead.stage_changed"));
    expect(mocks.enviar).toHaveBeenCalledTimes(1);
  });

  it("does not send again when the won card moves to a post-sale column", async () => {
    tables.crm_leads = [card(A)];
    await conversaoDeVendaHandler.handle(event(A));
    await conversaoDeVendaHandler.handle(event(A, "lead.stage_changed", STAGE_2));
    expect(mocks.enviar).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the after-sale card of a won origin", [card(A), copyOf(B, A)]],
    ["a chain A to B to C", [card(A), copyOf(B, A, { status: "lost" }), copyOf(C, B)]],
  ])("does not send the same purchase again from %s", async (_case, cards) => {
    tables.crm_leads = cards;
    tables.ad_conversion_dispatches = [sent(A, "Purchase", "google_ads")];
    const r = await conversaoDeVendaHandler.handle(event(cards.at(-1)!.id as string));
    expect(r.detail).toBe("ja_enviada_na_origem");
    expect(mocks.enviar).not.toHaveBeenCalled();
  });

  it.each([
    ["a new attempt", copyOf(B, A, { retomado_de_lead_id: A })],
    ["an after-sale card with another amount", copyOf(B, A, { value_cents: 90_000 })],
  ])("still sends %s: it is another sale", async (_case, copy) => {
    tables.crm_leads = [card(A), copy];
    tables.ad_conversion_dispatches = [sent(A, "Purchase", "google_ads")];
    await conversaoDeVendaHandler.handle(event(B));
    expect(mocks.enviar).toHaveBeenCalledTimes(1);
  });
});

describe("origin and copy processed out of order", () => {
  beforeEach(() => platform("google_ads"));

  it("does not send the origin's purchase after the copy already sent it", async () => {
    tables.crm_leads = [card(A), copyOf(B, A)];
    tables.ad_conversion_dispatches = [sent(B, "Purchase", "google_ads", { value_cents: 65_000, currency: "BRL" })];
    expect((await conversaoDeVendaHandler.handle(event(A))).detail).toBe("ja_enviada_na_origem");
    expect(mocks.enviar).not.toHaveBeenCalled();
  });

  it("compares with the amount that was reported, not with the one the origin has now", async () => {
    tables.crm_leads = [card(A, { value_cents: 90_000 }), copyOf(B, A)];
    tables.ad_conversion_dispatches = [sent(A, "Purchase", "google_ads", { value_cents: 65_000, currency: "BRL" })];
    expect((await conversaoDeVendaHandler.handle(event(B))).detail).toBe("ja_enviada_na_origem");
    expect(mocks.enviar).not.toHaveBeenCalled();
  });

  it("identifies the purchase the same way on both cards, so crossed sends are one on the platform", async () => {
    mocks.enviar.mockResolvedValue({ tipo: "transitorio", detalhe: "timeout" });
    tables.crm_leads = [card(A), copyOf(B, A)];
    await conversaoDeVendaHandler.handle(event(A));
    await conversaoDeVendaHandler.handle(event(B));
    expect(mocks.enviar.mock.calls.map((c) => c[1].eventoId)).toEqual([`${A}:Purchase`, `${A}:Purchase`]);
  });

  it("keeps the id of the first try when the amount is edited before the retry", async () => {
    mocks.enviar.mockResolvedValue({ tipo: "transitorio", detalhe: "timeout" });
    tables.crm_leads = [card(A), copyOf(B, A)];
    await conversaoDeVendaHandler.handle(event(B));
    tables.crm_leads = [card(A), copyOf(B, A, { value_cents: 70_000 })];
    await conversaoDeVendaHandler.handle(event(B));
    expect(mocks.enviar.mock.calls.map((c) => c[1].eventoId)).toEqual([`${A}:Purchase`, `${A}:Purchase`]);
  });
});

describe("stage conversions of the copy", () => {
  const meta = (metaEvent: string) => {
    platform("meta_ads");
    tables.crm_leads = [card(A, { status: "lost" }), copyOf(B, A, { status: "open" })];
    tables.meta_ads_conversion_rules = [
      { stage_id: STAGE_2, event_name: `MetaEtapa:${STAGE_2}`, meta_event: metaEvent, enabled: true, configured_at: "2026-01-01T00:00:00Z" },
    ];
    tables.ad_conversion_dispatches = [
      sent(A, `MetaEtapa:${STAGE_1}`, "meta_ads", { meta_event_name: "InitiateCheckout" }),
    ];
    return conversaoDeEtapaMetaHandler.handle(event(B, "lead.stage_changed", STAGE_2));
  };
  const google = (action: string) => {
    platform("google_ads");
    const copy = copyOf(B, A, { status: "open" });
    // A real copy inherits the origin's click identifiers.
    Object.assign(copy.source_metadata as Row, {
      ad_platform: "google_ads",
      ad_source_id: "gclid",
      google_customer_id: "1111111111",
      ad_raw: { click_identifiers: { gclid: "gclid" } },
    });
    tables.crm_leads = [card(A, { status: "lost" }), copy];
    tables.google_ads_conversion_rules = [
      {
        stage_id: STAGE_2, event_name: `Etapa:${STAGE_2}`, google_action_id: action, google_customer_id: null,
        google_login_customer_id: null, channel: "todos", enabled: true, configured_at: "2026-01-01T00:00:00Z",
        identificadores: ["ph"], identificadores_exigidos: [],
      },
    ];
    tables.ad_conversion_dispatches = [
      sent(A, `Etapa:${STAGE_1}`, "google_ads", { google_action_id: "555" }),
    ];
    return conversaoDeQualificacaoHandler.handle(event(B, "lead.stage_changed", STAGE_2));
  };

  it("does not repeat a Meta event the origin already sent", async () => {
    expect((await meta("InitiateCheckout")).detail).toBe("ja_enviada_na_origem");
    expect(mocks.enviar).not.toHaveBeenCalled();
  });

  it("does not repeat a Google action the origin already sent", async () => {
    expect((await google("555")).detail).toBe("ja_enviada_na_origem");
    expect(mocks.enviar).not.toHaveBeenCalled();
  });

  it("sends a different Meta event", async () => {
    await meta("LeadSubmitted");
    expect(mocks.enviar).toHaveBeenCalledTimes(1);
  });

  it("sends a different Google action", async () => {
    await google("777");
    expect(mocks.enviar).toHaveBeenCalledTimes(1);
  });
});
