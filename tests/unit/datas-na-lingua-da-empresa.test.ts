// @vitest-environment node
/**
 * Dates that reach a customer follow the company's language, not the product default.
 *
 * `IDIOMA_PADRAO` is pt-BR under `NODE_ENV=test` and English in production, so
 * relying on it hides the defect: this file replaces it with the production value.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { testarAcao, type CampanhaCarregada } from "@/lib/campanhas/acoes";
import { prepararCampanha } from "@/lib/campanhas/preparacao";
import { textoDaDeclaracao, type DadosDoAtestado } from "@/lib/lgpd/atestado-de-anonimizacao";
import { preencherModeloDeMensagem } from "@/lib/operacao/modelos-de-mensagem";

const { enviar } = vi.hoisted(() => ({
  enviar: vi.fn(async (..._args: unknown[]) => ({ status: "sent" })),
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: enviar }));
vi.mock("@/lib/atendimento/origem", () => ({
  beginServiceAtOrigin: async () => ({ conversation_id: "conv-1" }),
}));

vi.mock("@/lib/i18n/idiomas", async (original) => ({
  ...(await original<typeof import("@/lib/i18n/idiomas")>()),
  IDIOMA_PADRAO: "en",
}));

const ORG_ID = "22222222-2222-4222-8222-222222222222";

/** One row per table; filters are accepted and ignored, which is enough for one company. */
function banco(linhas: Record<string, unknown>): SupabaseClient {
  return {
    from(tabela: string) {
      const resposta = { data: linhas[tabela] ?? null, error: null };
      const consulta: object = new Proxy(
        {},
        {
          get: (_alvo, metodo) => {
            if (metodo === "maybeSingle") return async () => resposta;
            if (metodo === "then") return undefined;
            return () => consulta;
          },
        },
      );
      return consulta;
    },
  } as unknown as SupabaseClient;
}

const CONTATO = {
  id: "99999999-9999-4999-8999-999999999999",
  created_at: "2026-01-01T00:00:00Z",
  name: "Ana Paula",
  display_name: null,
  phone_number: "+5511999999999",
  email: null,
  is_blocked: false,
  is_personal: false,
  is_anonymized: false,
  consent: null,
  custom_fields: { entrega: "2026-03-04T00:30:00Z" },
};

const PEDIDO = {
  campanhaId: "c1",
  organizationId: ORG_ID,
  filtro: { incluir_contatos: [CONTATO.id] },
  corpo: "Entrega {{contato.entrega|data}}",
  contentVersion: 1,
  agora: new Date("2026-12-22T18:00:00.000Z"),
};

/** One contact, no suppressions, no other campaign. Inserted recipients are collected. */
function bancoDaCampanha(
  organizacao: Record<string, unknown> | Error,
  gravados: unknown[],
): SupabaseClient {
  return {
    from(tabela: string) {
      let unica = false;
      let depoisDoCursor = false;
      const resposta = () => {
        if (tabela === "organizations") {
          if (organizacao instanceof Error) throw organizacao;
          return { data: organizacao, error: null };
        }
        if (tabela !== "contacts") return { data: unica ? null : [], error: null };
        if (unica) return { data: CONTATO, error: null };
        return { data: depoisDoCursor ? [] : [CONTATO], error: null };
      };
      const consulta: object = new Proxy(
        {},
        {
          get: (_alvo, metodo) => {
            if (metodo === "then") {
              return (ok: (v: unknown) => unknown, falha: (e: unknown) => unknown) =>
                Promise.resolve().then(resposta).then(ok, falha);
            }
            return (...args: unknown[]) => {
              if (metodo === "maybeSingle") {
                unica = true;
                return consulta;
              }
              if (metodo === "insert") gravados.push(...(args[0] as unknown[]));
              if (metodo === "or" && String(args[0]).startsWith("created_at.")) depoisDoCursor = true;
              return consulta;
            };
          },
        },
      );
      return consulta;
    },
  } as unknown as SupabaseClient;
}

const CASOS = [
  ["pt-BR", "04/03/2026"],
  ["pt-PT", "04/03/2026"],
  ["es", "04/03/2026"],
  ["en", "03/04/2026"],
] as const;

describe("anonymization certificate", () => {
  // The document is written in Portuguese only, whatever the company language.
  it("prints day/month even when the product default is English", () => {
    const dados: DadosDoAtestado = {
      request_id: "11111111-2222-3333-4444-555555555555",
      organization_id: ORG_ID,
      organization_name: "Loja Exemplo",
      organization_document: null,
      organization_email: null,
      evidencia: { executor: null, ip: null, em: "2026-03-04T15:00:00.000Z", origem: "automatica" },
      escopo: "contact",
      fuso: "America/Sao_Paulo",
    };

    expect(textoDaDeclaracao(dados)).toContain("04/03/2026, 12:00:00 (America/Sao_Paulo)");
  });
});

describe.each(CASOS)("company language %s", (idioma, data) => {
  it("fills {{field|data}} in a message template in that language and time zone", async () => {
    const supabase = banco({
      organizations: { locale: idioma, timezone: "Europe/Lisbon" },
      message_templates: { id: "t1", title: "Entrega", body: "{{lead.custom_fields.entrega|data}}" },
      crm_leads: {
        id: "l1",
        contact_id: null,
        pipeline_id: null,
        // 00:30 in Lisbon is still the previous day in São Paulo, the old fixed zone.
        custom_fields: { entrega: "2026-03-04T00:30:00Z" },
      },
    });

    const modelo = await preencherModeloDeMensagem(
      {
        supabase,
        organizationId: ORG_ID,
        actor: { type: "api_token", id: "tok-1" },
        requestId: "req-1",
      },
      { templateId: "t1", leadId: "l1" },
    );

    expect(modelo.texto).toContain(data);
  });

  it("freezes the campaign text with {{field|data}} in that language and time zone", async () => {
    const gravados: Array<{ rendered_body: string }> = [];

    await prepararCampanha(bancoDaCampanha({ locale: idioma, timezone: "Europe/Lisbon" }, gravados), PEDIDO);

    expect(gravados.map((g) => g.rendered_body)).toEqual([`Entrega ${data}`]);
  });

  it("sends the campaign test message with the date in that language", async () => {
    enviar.mockClear();

    const r = await testarAcao(
      bancoDaCampanha({ locale: idioma, timezone: "Europe/Lisbon" }, []),
      {
        id: "c1",
        organization_id: ORG_ID,
        status: "ready",
        channel_session_id: "s1",
        message_body: PEDIDO.corpo,
        base_legal: "consent",
        message_mode: "text",
        provider_template_name: null,
        split_messages: false,
        midia_storage_path: null,
      } as unknown as CampanhaCarregada,
      CONTATO.id,
      new Date("2026-12-22T18:00:00.000Z"),
      "America/Sao_Paulo",
    );

    expect(r).toEqual({ ok: true, status: "sent" });
    expect((enviar.mock.calls[0]?.[2] as { body: string }).body).toBe(`Entrega ${data}`);
  });
});

describe("company language unreadable", () => {
  it("still prepares the campaign", async () => {
    const gravados: Array<{ rendered_body: string }> = [];

    await prepararCampanha(bancoDaCampanha(new Error("database unavailable"), gravados), PEDIDO);

    expect(gravados).toHaveLength(1);
    expect(gravados[0]?.rendered_body).toMatch(/^Entrega \d{2}\/\d{2}\/2026$/);
  });
});

