/**
 * GET/POST /api/v1/cron/proposta-travada — D3.
 *
 * Proposta entra em `enviando` ao ter o número alocado (send/route.ts). Se o
 * processo morrer entre a alocação e a resposta do WhatsApp, a linha fica
 * `enviando` para sempre — o mesmo defeito que `recover-stuck-messages`
 * (issue #129) resolveu para mensagem, aqui para proposta.
 *
 *   - volta `rascunho` toda proposta `enviando` mais velha que 5 min,
 *     RETENDO numero/ano (o número já foi reservado; devolver o abriria
 *     buraco na sequência) e gravando `ultima_falha_envio`;
 *   - abre UM aviso por organização por rodada (`agent_inbox_items`, kind
 *     `proposta_travada`, migration 0401);
 *   - não reenvia nada — mesma doutrina do `recover-stuck-messages`.
 *   - a proposal whose message exists (`metadata.proposal_id`, written before the provider
 *     call) is closed like a normal send when the message left, and keeps waiting while
 *     the message is queued with somebody to retry it.
 *   - a person's message queued because the channel is stopped or not configured has
 *     nobody to retry it: it is marked failed and the proposal returns to draft.
 *   - a message still queued with no reason after the deadline means the process died
 *     between writing it and hearing from the channel. If its echo is in the conversation
 *     it left, and the proposal is closed as sent. Otherwise it may have gone out: the
 *     proposal waits for a person as a draft that says so. Nothing is resent.
 */
import { recusaDeModulo } from "@/lib/instalacao/porta-de-modulo";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { IDS_POR_LOTE } from "@/lib/supabase/em-lotes";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { fecharEnvioDaProposta, type PropostaParaFechar } from "@/lib/propostas/fecho-do-envio";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";

export const dynamic = "force-dynamic";

export const STUCK_AFTER_MS = 5 * 60 * 1000;
const RECOVERY_LIMIT = 500;

interface PropostaTravada extends PropostaParaFechar {
  organization_id: string;
  message_id: string | null;
}

interface MensagemDaProposta {
  id: string;
  organization_id?: string;
  status: string;
  external_id?: string | null;
  created_at?: string;
  sent_by_user_id?: string | null;
  sent_via?: string | null;
  updated_at?: string | null;
  metadata?: { proposal_id?: string; queued_reason?: string; media_filename?: string } | null;
  conversation_id?: string;
  type?: string | null;
  body?: string | null;
}

const CAMPOS_DA_MENSAGEM = "id, organization_id, conversation_id, type, body, status, external_id, created_at, sent_by_user_id, sent_via, updated_at, metadata";
const MAY_HAVE_GONE_OUT = "O envio pode ter saído: confira a conversa com o cliente antes de reenviar.";

export interface RecuperarResult {
  scanned: number;
  revertidas: number;
  organizations: number;
}

export async function recuperarPropostasTravadas(
  admin: ReturnType<typeof createAdminClient>,
  now: Date,
  requestId: string,
  /**
   * O portão POR EMPRESA (#4871), injetado: `handle` passa
   * `(org) => moduloLigado(admin, "propostas", org)`. Obrigatório de propósito —
   * um padrão `async () => true` transformaria "esqueci de passar" em fail-open,
   * que é o defeito que esta fatia conserta.
   */
  permitida: (organizacaoId: string) => Promise<boolean>,
): Promise<RecuperarResult> {
  const cutoff = new Date(now.getTime() - STUCK_AFTER_MS).toISOString();

<<<<<<< HEAD
  const { data, error } = await admin
    .from("crm_proposals")
    .select("id, organization_id, message_id, substitui_id, lead_id, contact_id, numero, ano, total_cents, moeda, valid_until")
    .eq("status", "enviando")
    .lt("updated_at", cutoff)
    .limit(SCAN_LIMIT);
  if (error) throw new Error(`query_failed: ${error.message}`);

  const travadas = (data ?? []) as PropostaTravada[];
  if (travadas.length === 0) return { scanned: 0, revertidas: 0, organizations: 0 };

  // The message of each proposal: the recorded `message_id`, or, when the process died
  // before recording it, the one that carries the proposal id. Ids go in chunks: 500 of
  // them do not fit in a URL.
  const porId = await buscaEmLotes<MensagemDaProposta>(
    travadas.map((p) => p.message_id).filter((id): id is string => Boolean(id)),
    (lote) => admin.from("messages").select(CAMPOS_DA_MENSAGEM).in("id", lote),
  );
  if (porId.error) throw new Error(`query_messages_failed: ${porId.error.message}`);
  const porProposta = await buscaEmLotes<MensagemDaProposta>(
    travadas.filter((p) => !p.message_id).map((p) => p.id),
    (lote) => admin.from("messages").select(CAMPOS_DA_MENSAGEM).in("metadata->>proposal_id", lote),
  );
  if (porProposta.error) throw new Error(`query_messages_failed: ${porProposta.error.message}`);

  const mensagemDe = (p: PropostaTravada): MensagemDaProposta | undefined =>
    p.message_id
      ? porId.data.find((m) => m.id === p.message_id)
      : // An earlier attempt that failed does not count.
        porProposta.data.find(
          (m) => m.metadata?.proposal_id === p.id && m.organization_id === p.organization_id && m.status !== "failed",
        );

  /** The channel's own copy of this message, ingested as a send of ours; `null` = unreadable. */
  async function saiuNaConversa(orgId: string, m: MensagemDaProposta): Promise<boolean | null> {
    if (!m.conversation_id || !m.created_at) return false;
    const { data: ecos, error: erro } = await admin
      .from("messages")
      .select("id, type, body, external_id, metadata")
      .eq("organization_id", orgId)
      .eq("conversation_id", m.conversation_id)
      .eq("direction", "outbound")
      .eq("sent_via", "external_device")
      .gte("created_at", m.created_at)
      .limit(50);
    if (erro) {
      logger.error("[proposta-travada] leitura da conversa falhou", { error: erro.message, organization_id: orgId, requestId });
      return null;
    }
    // Without a caption any document would match: only the proposal's own file name does.
    const legenda = (m.body ?? "").trim();
    return ((ecos ?? []) as MensagemDaProposta[]).some(
      (e) =>
        e.id !== m.id && Boolean(e.external_id) && e.type === m.type &&
        (legenda
          ? (e.body ?? "").trim() === legenda
          : e.metadata?.media_filename === `${String(m.metadata?.proposal_id)}.pdf`),
    );
  }

  const elegiveis: PropostaTravada[] = [];
  const emDuvida = new Set<string>();
  const porqueDe = new Map<string, string>();
  for (const p of travadas) {
    const mensagem = mensagemDe(p);
    if (!mensagem || mensagem.status === "failed") {
      elegiveis.push(p);
      continue;
    }
    if (!(await permitida(p.organization_id))) continue;
    if (mensagem.status === "queued" && !mensagem.external_id) {
      const motivo = mensagem.metadata?.queued_reason;
      // Only these two have no retry of their own, and only for a person's message: the
      // watchdog re-sends automated ones, and a slowed-down send has its own event.
      const semDono =
        !!motivo &&
        (motivo === "channel_session_not_working" || motivo.endsWith("_not_configured")) &&
        !["ai", "automation", "system"].includes(mensagem.sent_via ?? "");
      // Touched a moment ago: a retry may be in flight.
      if ((motivo && !semDono) || (mensagem.updated_at ?? "") >= cutoff) {
        if (!p.message_id) await gravar(p, { message_id: mensagem.id });
        continue;
      }
      // A stopped or unconfigured channel certainly sent nothing; any other cut may have.
      const eco = semDono ? false : await saiuNaConversa(p.organization_id, mensagem);
      if (eco === null) continue;
      if (eco) {
        await admin
          .from("messages")
          .update({ status: "sent" })
          .eq("organization_id", p.organization_id)
          .eq("id", mensagem.id)
          .eq("status", "queued");
        await fechar(p, mensagem);
        continue;
      }
      const porque = traduzir(
        semDono
          ? "A conexão do WhatsApp estava parada ou por configurar e a mensagem não saiu. Religue a conexão e reenvie."
          : MAY_HAVE_GONE_OUT,
        await idiomaDoAviso(admin, p.organization_id),
      );
      // Claimed by status: if the send confirmed meanwhile, nothing changes here and the
      // next run sees it as sent.
      const { data: falhada, error: erroDaFalha } = await admin
        .from("messages")
        .update({
          status: "failed",
          error_code: semDono ? motivo : "send_timeout",
          error_message: porque,
        })
        .eq("organization_id", p.organization_id)
        .eq("id", mensagem.id)
        .eq("status", "queued")
        .select("id");
      if (erroDaFalha) {
        logger.error("[proposta-travada] update da mensagem falhou", { error: erroDaFalha.message, organization_id: p.organization_id, requestId });
      } else if ((falhada ?? []).length > 0) {
        porqueDe.set(p.id, porque);
        if (!semDono) emDuvida.add(p.id);
        elegiveis.push(p);
      }
      continue;
    }
    await fechar(p, mensagem);
  }

  async function fechar(p: PropostaTravada, mensagem: MensagemDaProposta) {
    const { count, error: erroDosItens } = await admin
      .from("crm_proposal_items")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", p.organization_id)
      .eq("proposal_id", p.id);
    if (erroDosItens) {
      logger.error("[proposta-travada] leitura dos itens falhou", { error: erroDosItens.message, organization_id: p.organization_id, requestId });
      return;
    }
    await fecharEnvioDaProposta(admin, {
      orgId: p.organization_id,
      proposta: p,
      messageId: mensagem.id,
      sentAt: mensagem.created_at ?? now.toISOString(),
      actorUserId: mensagem.sent_by_user_id ?? null,
      temItens: (count ?? 0) > 0,
      requestId,
    });
  }

  async function gravar(p: PropostaTravada, patch: Record<string, unknown>) {
    const { error: erro } = await admin
      .from("crm_proposals")
      .update(patch)
      .eq("organization_id", p.organization_id)
      .eq("id", p.id)
      .eq("status", "enviando");
    if (erro) logger.error("[proposta-travada] update falhou", { error: erro.message, organization_id: p.organization_id, requestId });
  }

=======
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
  const porOrg = new Map<string, PropostaTravada[]>();
  const permissaoPorOrg = new Map<string, boolean>();
  let cursor: string | null = null;
  let scanned = 0;
  let selecionadas = 0;

  // Only eligible proposals consume the recovery budget. A page filled with
  // queued messages or disabled organizations must not hide later rows.
  while (selecionadas < RECOVERY_LIMIT) {
    let consulta = admin
      .from("crm_proposals")
      .select("id, organization_id, message_id")
      .eq("status", "enviando")
      .lt("updated_at", cutoff)
      .order("id", { ascending: true });
    if (cursor !== null) consulta = consulta.gt("id", cursor);
    const { data, error } = await consulta.limit(IDS_POR_LOTE);
    if (error) throw new Error(`query_failed: ${error.message}`);
    const pagina = (data ?? []) as PropostaTravada[];
    if (pagina.length === 0) break;
    const ultimoId = pagina[pagina.length - 1]!.id;
    if (cursor !== null && ultimoId <= cursor) throw new Error("query_failed: proposal cursor did not advance");
    cursor = ultimoId;

    // A queued message is still waiting to send. Returning its proposal to
    // draft would enable a duplicate manual send. A proposal with no message
    // ID is eligible for recovery as before. Each page bounds the IN query.
    const idsDeMensagem = [...new Set(pagina.map((p) => p.message_id).filter((id): id is string => id !== null))];
    const statusPorMensagem = new Map<string, string>();
    if (idsDeMensagem.length > 0) {
      const { data: mensagens, error: msgErr } = await admin.from("messages").select("id, status").in("id", idsDeMensagem);
      if (msgErr) throw new Error(`query_messages_failed: ${msgErr.message}`);
      for (const m of mensagens ?? []) statusPorMensagem.set(m.id, m.status);
    }

    for (const proposta of pagina) {
      scanned += 1;
      if (statusPorMensagem.get(proposta.message_id ?? "") === "queued") continue;
      const orgId = proposta.organization_id;
      if (!permissaoPorOrg.has(orgId)) permissaoPorOrg.set(orgId, await permitida(orgId));
      if (!permissaoPorOrg.get(orgId)) continue;
      const grupo = porOrg.get(orgId) ?? [];
      grupo.push(proposta);
      porOrg.set(orgId, grupo);
      selecionadas += 1;
      if (selecionadas >= RECOVERY_LIMIT) break;
    }
  }

  let revertidas = 0;
  let organizacoesComAviso = 0;

  for (const [orgId, props] of porOrg) {
<<<<<<< HEAD
    // A camada POR EMPRESA (#4871): a rodada é GLOBAL (uma linha por empresa no
    // mesmo `select`), então a permissão é perguntada por organização antes de
    // tocar nas linhas dela. `moduloLigado` aplica as duas réguas — a instalação
    // como teto e a linha `desligado` da empresa — e leitura que falha devolve
    // `false`: a proposta daquela empresa fica presa mais uma rodada, que é
    // reversível, em vez de ser mexida por quem desligou o módulo.
    if (!(await permitida(orgId))) continue;
    // `.eq("status", "enviando")` no UPDATE é o claim atômico: se a mensagem
    // confirmou entre o SELECT e o UPDATE, a linha já não está `enviando` e
    // não é tocada — sem isso, o cron reverteria um envio que na verdade
    // chegou ao cliente.
    const { data: updated, error: updErr } = await buscaEmLotes<{ id: string }>(
      props.map((p) => p.id),
      (lote) =>
        admin
          .from("crm_proposals")
          .update({
            status: "rascunho",
            ultima_falha_envio: `Envio não confirmado em ${STUCK_AFTER_MS / 60000} min — devolvida a rascunho por proposta-travada.`,
          })
          .in("id", lote)
          .eq("status", "enviando")
          .select("id"),
    );
=======
    // Keep the atomic status guard on every write batch: a concurrent
    // confirmation must never be reverted. Bounded ID lists fit the REST URL.
    const idsAtualizados: string[] = [];
    for (let i = 0; i < props.length; i += IDS_POR_LOTE) {
      const { data: updated, error: updErr } = await admin
        .from("crm_proposals")
        .update({
          status: "rascunho",
          ultima_falha_envio: `Envio não confirmado em ${STUCK_AFTER_MS / 60000} min — devolvida a rascunho por proposta-travada.`,
        })
        .in("id", props.slice(i, i + IDS_POR_LOTE).map((p) => p.id))
        .eq("status", "enviando")
        .select("id");
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079

      if (updErr) {
        logger.error("[proposta-travada] update falhou", { error: updErr.message, organization_id: orgId, requestId });
        continue;
      }
      idsAtualizados.push(...(updated ?? []).map((p) => p.id));
    }
<<<<<<< HEAD
    // A more specific reason replaces the generic one, where this run reverted the row.
    for (const { id } of updated) {
      const porque = porqueDe.get(id);
      if (!porque) continue;
      const { error: erro } = await admin
        .from("crm_proposals")
        .update({ ultima_falha_envio: porque })
        .eq("organization_id", orgId)
        .eq("id", id)
        .eq("status", "rascunho");
      if (erro) logger.error("[proposta-travada] motivo não gravado", { error: erro.message, organization_id: orgId, requestId });
    }

    const n = updated.length;
=======
    const n = idsAtualizados.length;
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
    if (n === 0) continue;
    revertidas += n;
    organizacoesComAviso += 1;

    // A Central mostra o texto como foi gravado: o aviso nasce no idioma da organização.
    const idioma = await idiomaDoAviso(admin, orgId);
    const { error: inboxErr } = await admin.from("agent_inbox_items").insert({
      organization_id: orgId,
      kind: "proposta_travada",
      severity: "critical",
      title:
        n === 1
          ? traduzir("Uma proposta não confirmou o envio", idioma)
          : preencher(traduzir("{n} propostas não confirmaram o envio", idioma), { n }),
      body: preencher(
        traduzir(
          updated.some(({ id }) => emDuvida.has(id))
            ? "Ficaram mais de {minutos} minutos em envio e voltaram a rascunho, com o número mantido. O envio pode ter saído: confira a conversa com o cliente antes de reenviar — nada foi reenviado sozinho."
            : "Ficaram mais de {minutos} minutos em envio e voltaram a rascunho, com o número mantido. Verifique a conexão do WhatsApp e reenvie manualmente — nada foi reenviado sozinho.",
          idioma,
        ),
        { minutos: STUCK_AFTER_MS / 60000 },
      ),
      // "proposal" é a chave de `REFERENCIAS_DE_AVISO` (lib/ai/inbox-destino.ts)
      // — não o nome da tabela. Errar aqui faz o botão "Abrir proposta" nunca
      // aparecer (falha fechada, sem erro visível).
      ref_kind: "proposal",
      ref_id: idsAtualizados[0] ?? null,
    });
    if (inboxErr) {
      logger.error("[proposta-travada] aviso na Central falhou", { error: inboxErr.message, organization_id: orgId, requestId });
    }
  }

  return { scanned, revertidas, organizations: organizacoesComAviso };
}

/**
 * Os passos que rodam DEPOIS do portão do piso ocioso, na ordem do arquivo.
 * `tests/unit/cron-passa-pelo-portao.test.ts` lê o AST e reprova se divergir:
 * passo novo aqui embaixo NÃO roda numa instalação sem proposta em `enviando`.
 */
const PASSOS_DEPOIS_DO_PORTAO = [
  "const admin",
  "if (!(await moduloLigado(admin, \"propostas\")))",
  "let result",
  "try",
  "if (result.revertidas > 0)",
  "return",
] as const;
void PASSOS_DEPOIS_DO_PORTAO;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });

  // #3694 (crédito: um contribuidor): instalação sem NENHUMA proposta em `enviando`
  // saía vazia 117 de 117 vezes. O sinal do piso ocioso é a mesma condição da
  // consulta abaixo (`status = 'enviando'`) — o corte de 5 min continua sendo da
  // rodada real, porque o sinal sem ele é mais largo. Esperar o TTL de 30 s aqui
  // não custa nada: a proposta só é "presa" depois de 5 min.
  if (await recursoOcioso("propostas")) return ok({ pulado: "recurso_ocioso" }, { requestId });

  const admin = createAdminClient();
  // #4871: `propostas` é o módulo dono destas linhas. Instalação desligada não
  // roda — e diz isso na resposta, em vez de um `revertidas: 0` que se confunde
  // com "nada estava preso". Fica DEPOIS do portão do piso ocioso de propósito:
  // instalação ociosa sai antes de pagar a leitura do módulo (é o passo novo
  // declarado em PASSOS_DEPOIS_DO_PORTAO).
  if (!(await moduloLigado(admin, "propostas"))) return await recusaDeModulo(requestId, ok({ pulado: "modulo_desligado" }, { requestId }));

  let result: RecuperarResult;
  try {
    result = await recuperarPropostasTravadas(admin, new Date(), requestId, (orgId) =>
      moduloLigado(admin, "propostas", orgId),
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logger.error("[proposta-travada] falhou", { error: detail, requestId });
    return fail("internal_error", "Failed to recover stuck proposals.", 500, { requestId });
  }

  if (result.revertidas > 0) {
    void audit({
      action: "proposal.recovered_from_stuck", organizationId: null, bypassedRls: true,
      metadata: result as unknown as Record<string, unknown>, requestId,
    });
  }
  return ok(result, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> { return handle(req); }
export async function POST(req: NextRequest): Promise<Response> { return handle(req); }
