/**
 * Anti-banimento do envio AUTOMATIZADO: limite diário da sessão e espaçamento
 * 1.2s + jitter.
 *
 * ═══ A JANELA DE HORÁRIO NÃO MORA MAIS AQUI ═══
 *
 * Se você veio procurar por `withinSendWindow()`: ela foi REMOVIDA, e não por
 * arrumação. Ela media a janela com `new Date().getHours()` — o relógio do
 * processo —, e o contêiner de produção roda em UTC (`TZ=UTC`, declarado no
 * `Dockerfile.scheduler` e no `docker-compose.prod.yml`). A faixa "7h–22h"
 * virava 4h–19h de Brasília: a automação represava um envio das 19h30 até as
 * 4h da manhã, e mandava mensagem para o cliente às 5h.
 *
 * Pior que o fuso: era uma SEGUNDA régua. A faixa que o dono do negócio
 * configura em Conexões › Proteção de envio valia para o agente de IA e não
 * valia para a automação, sem nada na tela dizendo isso.
 *
 * A janela agora é UMA só, vem de `channel_knobs` e é avaliada no fuso do
 * tenant: `lib/automation/janela-do-canal.ts`, que chama a mesma regra pura
 * de `lib/agent-engine/pacing/`. Precisa de janela? Use aquele módulo — não
 * ressuscite uma régua local aqui.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { dayStartInTz, janelaDeEnvioAberta, proximaAberturaDaJanela } from "@/lib/agent-engine/pacing/engine";
import { decidirEspacamento, lerEstadoDoPacing, tetoDoNumero } from "@/lib/agent-engine/pacing/ledger-supabase";
import { avisarTetoDiario } from "@/lib/automation/aviso-de-teto";
import { knobsDoCanal } from "@/lib/automation/janela-do-canal";
import { canalTemRiscoDeBanimento } from "@/lib/channels/capabilities";

export interface ThrottleVerdict {
  allowed: boolean;
  retry_at?: string;
  reason?: string;
  /** The ledger row already taken for this send; settle it with `fecharVaga`. */
  reservaId?: string;
}

/**
 * The number's daily cap for automated sends. Same ledger (`pacing_ledger`) and
 * same rule (warm-up and `daily_message_limit`) as token sends and the agent.
 * Spacing is not decided here: `espacarEnvio` handles it.
 * Call it with `reservar` right before the send: counting and taking the slot then happen
 * in one step in the database. Settle every allowed send with `fecharVaga`.
 */
export async function checkDailyLimit(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
  opcoes: { reservar?: boolean } = {},
): Promise<ThrottleVerdict> {
  const { data: session, error } = await admin
    .from("channel_sessions")
    .select("provider, daily_message_limit")
    .eq("id", channelSessionId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  // Without the number's limit nothing automated goes out; ask again soon.
  if (error) {
    return { allowed: false, retry_at: new Date(Date.now() + 300_000).toISOString(), reason: "daily_limit" };
  }
  const linha = session as { provider?: string; daily_message_limit?: number | null } | null;
  if (!canalTemRiscoDeBanimento(linha?.provider)) return { allowed: true };

  const agora = new Date();
  const knobs = await knobsDoCanal(admin, organizationId, channelSessionId);
  const estado = await lerEstadoDoPacing(admin, organizationId, channelSessionId, {
    agora,
    timezone: knobs.timezone,
  });
  const limites = {
    agora,
    estado,
    // Warm-up only for a number whose activation date is known; the number's own
    // daily limit always applies.
    warmupDailyCaps: estado.numberActivatedAt ? knobs.warmupDailyCaps : [],
    crmDailyLimit: linha?.daily_message_limit ?? null,
  };
  let decisao = decidirEspacamento({ ...limites, throttleMs: 0, jitterMaxMs: 0, timezone: knobs.timezone });
  if (decisao.liberado || decisao.motivo !== "teto_diario") {
    const teto = tetoDoNumero(limites);
    if (!opcoes.reservar || teto === null) return { allowed: true };
    const { data: reservaId, error: erroDaReserva } = await admin.rpc("fn_reservar_envio", {
      p_organization_id: organizationId,
      p_channel_session_id: channelSessionId,
      p_desde: dayStartInTz(agora, knobs.timezone).toISOString(),
      p_teto: teto,
    });
    if (erroDaReserva) {
      return { allowed: false, retry_at: new Date(Date.now() + 300_000).toISOString(), reason: "daily_limit" };
    }
    if (reservaId) return { allowed: true, reservaId: reservaId as string };
    // Another send took the last slot between the read and the reservation.
    decisao = decidirEspacamento({
      ...limites,
      estado: { ...estado, sentToday: teto },
      throttleMs: 0,
      jitterMaxMs: 0,
      timezone: knobs.timezone,
    });
    if (decisao.liberado) return { allowed: true };
  }
  await avisarTetoDiario(admin, organizationId, channelSessionId);
  // The count resets at local midnight; retry when the sending window opens after it.
  const retryAt =
    !Number.isFinite(estado.sentToday) || janelaDeEnvioAberta(decisao.liberaEm, knobs)
      ? decisao.liberaEm
      : proximaAberturaDaJanela(decisao.liberaEm, knobs);
  return { allowed: false, retry_at: retryAt.toISOString(), reason: "daily_limit" };
}

export const AUTOMATED_SEND_SPACING_MS = 1200;

export function jitterMs(): number {
  return Math.floor(Math.random() * 801);
}

/**
 * Espaçamento entre envios automatizados do MESMO número, dentro do tique do
 * drain. Intervalo fixo é assinatura de robô, daí o jitter.
 *
 * O estado é de módulo — suficiente para a instância única do cron, e é o que
 * já valia quando isto morava dentro da ação de WhatsApp. Virou função aqui
 * porque a ação de IA precisa do MESMO espaçamento: duas cópias do contador
 * dariam a cada uma seu próprio relógio, e duas ações na mesma regra
 * disparariam em rajada pelo mesmo número — exatamente o padrão que faz o
 * WhatsApp banir.
 */
const _ultimoEnvioPorSessao = new Map<string, number>();

export async function espacarEnvio(sessionId: string): Promise<void> {
  const ultimo = _ultimoEnvioPorSessao.get(sessionId) ?? 0;
  const esperar = ultimo + AUTOMATED_SEND_SPACING_MS + jitterMs() - Date.now();
  if (esperar > 0) await new Promise((r) => setTimeout(r, esperar));
  _ultimoEnvioPorSessao.set(sessionId, Date.now());
}
