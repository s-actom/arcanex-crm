/**
 * The notice to the person (GDPR art. 12) and the certificate of an erasure request.
 *
 * Both state that the data is gone, so both wait for the request to CLOSE: the rows that
 * only cite the person, the files, and whoever was still writing. The redact worker
 * registers what is owed in `lgpd_avisos_por_enviar` before the cascade erases the
 * address; `fn_lgpd_concluir_pedidos` releases it; the storage-redaction cron calls here.
 *
 * Neither failure reopens the request: what the person is entitled to is the erasure.
 * The reason stays in `result.art12_notice` and `result.atestado`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { valorDaInstalacao } from "@/lib/instalacao/config";
import { evidenciaDoPedido, type DadosDoAtestado } from "@/lib/lgpd/atestado-de-anonimizacao";
import { avisarTitularAposApagamento } from "@/lib/lgpd/aviso-apos-apagar";
import { emitirAtestadoDeAnonimizacao, type AtestadoEmitido } from "@/lib/lgpd/emitir-atestado";
import { logger } from "@/lib/logger";

interface AvisoDevido {
  request_id: string;
  organization_id: string;
  email: string | null;
  received_at: string;
  scope: string | null;
  execucao: unknown;
  /** Already sent by a run that did not get to the certificate. */
  art12_notice: string | null;
}

async function registar(admin: SupabaseClient, aviso: AvisoDevido, resultado: object, fim: boolean): Promise<void> {
  const { error } = await admin.rpc("fn_lgpd_registar_aviso", {
    p_pedido: aviso.request_id,
    p_org: aviso.organization_id,
    p_resultado: resultado,
    p_fim: fim,
  });
  if (error) throw new Error(`erasure_notice_not_recorded: ${error.message}`);
}

async function emitirAtestado(admin: SupabaseClient, aviso: AvisoDevido): Promise<AtestadoEmitido | { erro: string }> {
  const { request_id: requestId, organization_id: organizationId } = aviso;
  try {
    const { data } = await admin
      .from("organizations")
      .select("legal_name, display_name, cnpj, dpo_email, timezone, locale")
      .eq("id", organizationId)
      .maybeSingle();
    const org = data as Record<"legal_name" | "display_name" | "cnpj" | "dpo_email" | "timezone" | "locale", string | null> | null;
    const dados: DadosDoAtestado = {
      request_id: requestId,
      organization_id: organizationId,
      organization_name: org?.legal_name ?? org?.display_name ?? "não informado",
      organization_document: org?.cnpj ?? null,
      // Same fallback as the access report: the organization's officer, then the installation's.
      organization_email: org?.dpo_email?.trim() || (await valorDaInstalacao("LGPD_DPO_EMAIL")).valor?.trim() || null,
      evidencia: evidenciaDoPedido(aviso.execucao, new Date().toISOString()),
      escopo: aviso.scope === "tenant" ? "tenant" : "contact",
      fuso: org?.timezone ?? "America/Sao_Paulo",
      idioma: org?.locale ?? null,
    };
    const emitido = await emitirAtestadoDeAnonimizacao(admin, dados);
    await audit({
      action: "lgpd.atestado_emitido",
      organizationId,
      resourceType: "lgpd_request",
      resourceId: requestId,
      metadata: {
        codigo: emitido.codigo_curto,
        algoritmo: emitido.algoritmo,
        sha256: emitido.sha256,
        path: emitido.path,
        escopo: dados.escopo,
        origem: dados.evidencia.origem,
      },
      bypassedRls: true,
    });
    return emitido;
  } catch (erroDoAtestado) {
    const motivo = erroDoAtestado instanceof Error ? erroDoAtestado.message : String(erroDoAtestado);
    logger.warn("lgpd: atestado de anonimização não emitido", { requestId, motivo });
    return { erro: motivo };
  }
}

/** Requests per call, whatever the time left. */
const AVISOS_POR_RODADA = 50;

/** Sends what closed requests owe, until none is left or `ate` (epoch ms) passes. */
export async function avisarPedidosFechados(admin: SupabaseClient, ate: number): Promise<void> {
  for (let i = 0; i < AVISOS_POR_RODADA && Date.now() < ate; i++) {
    const { data, error } = await admin.rpc("fn_lgpd_reclamar_aviso");
    if (error) throw new Error(`erasure_notice_claim_failed: ${error.message}`);
    const aviso = data as AvisoDevido | null;
    if (!aviso?.request_id) return;

    if (!aviso.art12_notice) {
      const envio = await avisarTitularAposApagamento(admin, {
        organizationId: aviso.organization_id,
        requestId: aviso.request_id,
        emailTitular: aviso.email,
        recebidoEm: new Date(aviso.received_at),
      });
      const art12Notice = envio.enviado ? "sent" : envio.motivo;
      // Recorded before the certificate: a run that dies in between does not send it twice.
      await registar(admin, aviso, { art12_notice: art12Notice }, false);
      await audit({
        action: "lgpd.erasure_notice",
        organizationId: aviso.organization_id,
        resourceType: "lgpd_request",
        resourceId: aviso.request_id,
        metadata: { art12_notice: art12Notice },
        bypassedRls: true,
      });
    }
    await registar(admin, aviso, { atestado: await emitirAtestado(admin, aviso) }, true);
  }
}
