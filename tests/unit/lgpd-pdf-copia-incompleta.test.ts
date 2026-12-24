/**
 * A copy that is missing parts says so next to the totals, in the language of
 * the document; a complete one reads as before.
 */
import { isValidElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { PERFIS_DO_PAIS } from "@/lib/legal/perfil-do-pais";
import type { ExportPayload } from "@/lib/lgpd/export-collector";
import { LgpdExportPdf } from "@/lib/lgpd/pdf-renderer";

function textos(no: ReactNode): string[] {
  if (typeof no === "string" || typeof no === "number") return [String(no)];
  if (Array.isArray(no)) return no.flatMap(textos);
  if (isValidElement(no)) return textos((no.props as { children?: ReactNode }).children);
  return [];
}

const base = {
  request_id: "3f2a9c10-0000-4000-8000-000000000001",
  organization_id: "8c1d4e20-0000-4000-8000-000000000002",
  organization_legal_name: "Empresa",
  organization_display_name: "Empresa",
  documento_rotulo: "CPF",
  generated_at: "2026-08-13T12:00:00.000Z",
  contact: null,
  consents: [],
  conversations: [],
  messages_count_total: 600,
  messages_recent: [],
  messages_completas: Array.from({ length: 500 }, () => ({})),
  group_messages_authored: [],
  leads: [],
  orders: [],
  activities: [],
  appointments: [],
  lead_field_proposals: [],
  honorarios_contratos: [],
  honorarios_parcelas: [],
  sales: [],
  proposals: [],
  tasks: [],
  webhook_captures: [],
  audit_log_extract: [],
  meeting_deliveries: [],
  meeting_notices: [],
  replies: [],
  checkpoints: [],
  mcp_pedidos_de_acesso: [],
  mcp_acessos: [],
} as unknown as ExportPayload;

const PT = PERFIS_DO_PAIS.PT!.papel;
const pdf = (patch: Partial<ExportPayload>) =>
  textos(LgpdExportPdf({ data: { ...base, ...patch } as ExportPayload })).join(" ").replace(/\s+/g, " ");

const FALHA = {
  secoes_no_limite: ["messages_completas"],
  partes_em_falta: [{ parte: "messages_completas", motivo: "x" }],
};

describe("LGPD PDF of an incomplete copy", () => {
  it("says which part is missing, why, and what the totals count", () => {
    const texto = pdf(FALHA);
    expect(texto).toContain("Esta cópia está incompleta");
    expect(texto).toContain("A leitura da base falhou, mesmo depois de repetida, em: mensagens.");
    expect(texto).toContain("Das 600 mensagens contadas na base, o arquivo data.json traz 500.");
    expect(texto.indexOf("Esta cópia está incompleta")).toBeGreaterThan(texto.indexOf("Total de conversas"));
  });

  it("says when a section reached its record limit", () => {
    const texto = pdf({ secoes_no_limite: ["conversations", "orders"] });
    expect(texto).toContain("Atingiram o número máximo de registros e podem ter mais: conversas, orders.");
    expect(texto).toContain("O total de conversas conta só o que foi lido.");
    expect(texto).not.toContain("A leitura da base falhou");
  });

  it("speaks European Portuguese to a Portuguese document", () => {
    const texto = pdf({ ...FALHA, papel_controlador: PT.controlador, papel_encarregado: PT.encarregado });
    expect(texto).toContain("A leitura da base de dados falhou");
    expect(texto).toContain("o ficheiro data.json traz 500.");
  });

  it("leaves a complete copy exactly as it was", () => {
    expect(pdf({ secoes_no_limite: [] })).toBe(pdf({}));
    expect(pdf({})).not.toContain("incompleta");
  });
});
