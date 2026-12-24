// @vitest-environment node
/**
 * Dates that reach a customer follow the company's language, not the product default.
 *
 * `IDIOMA_PADRAO` is pt-BR under `NODE_ENV=test` and English in production, so
 * relying on it hides the defect: this file replaces it with the production value.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { textoDaDeclaracao, type DadosDoAtestado } from "@/lib/lgpd/atestado-de-anonimizacao";
import { preencherModeloDeMensagem } from "@/lib/operacao/modelos-de-mensagem";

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

const CASOS = [
  ["pt-BR", "04/03/2026"],
  ["pt-PT", "04/03/2026"],
  ["es", "04/03/2026"],
  ["en", "03/04/2026"],
] as const;

describe.each(CASOS)("company language %s", (idioma, data) => {
  it("writes the anonymization certificate date in that language", () => {
    const dados: DadosDoAtestado = {
      request_id: "11111111-2222-3333-4444-555555555555",
      organization_id: ORG_ID,
      organization_name: "Loja Exemplo",
      organization_document: null,
      organization_email: null,
      evidencia: { executor: null, ip: null, em: "2026-03-04T15:00:00.000Z", origem: "automatica" },
      escopo: "contact",
      fuso: "America/Sao_Paulo",
      idioma,
    };

    expect(textoDaDeclaracao(dados)).toContain(`${data}, 12:00:00 (America/Sao_Paulo)`);
  });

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
});
