import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { adiarAteAJanelaAbrir } from "@/lib/automation/janela-do-canal";
import { espacarEnvio } from "@/lib/automation/throttle";
import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { alocarNumero } from "@/lib/propostas/numeracao";
import { decidirVersao } from "@/lib/propostas/versao";
import { salvarPdfDaProposta } from "@/lib/propostas/storage";
import { montarPdfDaProposta } from "@/lib/propostas/pdf-da-proposta";
import { montarDocumentoDaProposta } from "@/lib/propostas/documento/documento-da-proposta";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { sePropostasDesligadas } from "@/lib/propostas/porta";
import { fecharEnvioDaProposta } from "@/lib/propostas/fecho-do-envio";
import { moedaQueFicouNoNegocio } from "@/lib/propostas/valor-do-negocio";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

<<<<<<< HEAD
=======
/**
 * N2 — traduz o código de recusa do agendamento em frase legível para a
 * timeline (`proposal_followup_skipped`). Códigos desconhecidos (futuros)
 * viajam crus em vez de virarem frase inventada.
 */
function motivoDaRecusa(codigo: string): string {
  if (codigo === "instante_fora_da_janela") return "a data calculada cai fora da janela de agendamento permitida";
  if (codigo === "instante_no_passado") return "a data calculada já passou";
  if (codigo === "instante_invalido") return "a data calculada é inválida";
  if (codigo === "negocio_nao_encontrado") return "o negócio não foi encontrado";
  if (codigo === "negocio_sem_contato") return "o negócio está sem contato vinculado";
  if (codigo === "cliente_nao_encontrado") return "o contato não foi encontrado";
  if (codigo === "contato_bloqueado") return "o contato bloqueou o atendimento";
  return codigo;
}

>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
export async function POST(_req: NextRequest, ctx: Ctx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "crm_proposals" });
  if (!authz.ok) return authz.response;
  const desligada = await sePropostasDesligadas(authz.org.orgId, requestId);
  if (desligada) return desligada;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { id } = await ctx.params;
  const admin = createAdminClient();
  const sessao = await createClient();

  // Lida com o cliente de quem pede: a proposta segue a visibilidade do negócio e da conversa.
  const { data: proposta } = await sessao
    .from("crm_proposals")
    .select("*")
    .eq("organization_id", authz.org.orgId)
    .eq("id", id)
    .maybeSingle();
  if (!proposta) return fail("not_found", t("Proposta não encontrada."), 404, { requestId });

  // A chamada vale pelo efeito de validação: lança para qualquer status que
  // não seja `rascunho`, e o catch abaixo vira o 409 (o valor de retorno não
  // é mais usado — só rascunho chega até aqui).
  try {
    decidirVersao(proposta as never);
  } catch {
    return fail("proposal_context_stale", t("Esta proposta não pode ser enviada neste estado."), 409, { requestId });
  }

  const { data: itens } = await admin
    .from("crm_proposal_items")
    .select("*")
    .eq("organization_id", authz.org.orgId)
    .eq("proposal_id", id)
    .order("position");
  if (!itens) return fail("internal_error", t("Não foi possível carregar os itens da proposta."), 500, { requestId });

  // C1 da spec de 27/09 — sem modelo CONFIRMADO não há documento. Antes a
  // proposta seguia e caía no PDF legado (`renderPropostaPdf`), que não tem as
  // seções do modelo: o cliente recebia um arquivo diferente do que a tela
  // mostrava, e a diferença era invisível. Mesma frase da prévia
  // (`lib/propostas/pdf-da-proposta.ts`).
  if (!proposta.template_slug) {
    return fail("validation_failed", t("Escolha e confirme o modelo da proposta antes de enviar."), 422, { requestId });
  }

  // §7 item 2 da spec — enviar com o documento cheio de "[a definir]" é pior
  // que não enviar: o cliente recebe o PDF com a pendência que a tela já
  // avisava e ninguém tinha bloqueado.
  // D1 da spec de 26/09: o documento é calculado num lugar só, e é o MESMO
  // objeto que trava, congela no snapshot e vira o PDF abaixo.
  //
  // ⚠️ A checada de pendência fica AQUI, e não só dentro de
  // `montarPdfDaProposta`: ela precisa acontecer ANTES de alocar número, e a
  // função compartilhada só roda depois dele (o número vai impresso no PDF). A
  // MONTAGEM do arquivo, essa sim, é a função — a prévia da tela monta o PDF
  // por ela e não diverge por construção.
  const { data: contatoParaDoc } = proposta.template_slug && proposta.contact_id
    ? await admin
        .from("contacts")
        .select("name, display_name")
        .eq("organization_id", authz.org.orgId)
        .eq("id", proposta.contact_id)
        .maybeSingle()
    : { data: null };
  const documento = await montarDocumentoDaProposta(admin, authz.org.orgId, proposta as never, contatoParaDoc ?? null);
  if (!documento) return fail("validation_failed", t("Escolha e confirme o modelo da proposta antes de enviar."), 422, { requestId });
  if (itens.length === 0 && documento.modelo.mostrarItens !== false) {
    return fail("validation_failed", t("A proposta não tem itens."), 422, { requestId });
  }
  if (itens.length > 0 && proposta.pricing_status === "missing") {
    const semPreco = itens.filter((it) => it.preco_unitario_cents === null).map((it) => it.descricao);
    return fail("validation_failed", t(`Item sem preço definido: ${semPreco.join(", ")}. Defina o preço antes de enviar.`), 422, { requestId });
  }
  if (documento && documento.camposFaltando.length > 0) {
    return fail(
      "validation_failed",
      t("Faltam {n} campo(s) do documento antes de enviar: {lista}. Abra a proposta e preencha.")
        .replace("{n}", String(documento.camposFaltando.length))
        .replace("{lista}", documento.camposFaltando.map((c) => t(c.rotulo)).join(", ")),
      422,
      { requestId },
    );
  }

  // D5, último item da tabela: a proposta grava a conversa do turno que a
  // originou (Task 7) — o envio prefere ESSA conversa, e só cai no fallback
  // "mais recente do contato" para propostas manuais antigas sem o campo.
  // `contact_id` entra no filtro (revisão C3): sem ele, uma referência
  // gravada errada (outro contato) seria usada do mesmo jeito, mandando o
  // PDF/preços desta proposta no WhatsApp de um contato que não é o dela.
  const { data: conversa } = proposta.conversation_id
    ? await admin
        .from("conversations")
        .select("id, channel_session_id")
        .eq("organization_id", authz.org.orgId)
        .eq("id", proposta.conversation_id)
        .eq("contact_id", proposta.contact_id)
        .maybeSingle()
    : await admin
        .from("conversations")
        .select("id, channel_session_id")
        .eq("organization_id", authz.org.orgId)
        .eq("contact_id", proposta.contact_id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
  if (!conversa) return fail("validation_failed", t("Nenhuma conversa com este contato para enviar."), 422, { requestId });

  // ─── THROTTLE PRIMEIRO — antes de gastar numero ou gerar PDF (correção 1/2) ───
  const foraDaJanela = await adiarAteAJanelaAbrir(admin, authz.org.orgId, conversa.channel_session_id);
  if (foraDaJanela) {
    return fail("validation_failed", t("Fora do horário de envio configurado. Tente novamente mais tarde."), 422, { requestId });
  }
  // A person pressing send is neither held by the daily cap nor counted in it.

  const { data: contato } = await admin
    .from("contacts")
    .select("name, display_name, email, phone_number")
    .eq("organization_id", authz.org.orgId)
    .eq("id", proposta.contact_id)
    .maybeSingle();

  // C4/D4: só chega até aqui quem está em `rascunho` (decidirVersao lança
  // para qualquer outro status, virando 409 acima). Criar a v2 é
  // responsabilidade exclusiva da rota de revisão — o envio nunca mais cria
  // versão: `propostaAlvo` é sempre a própria proposta.
  const propostaAlvo = proposta;

  // ─── Claim the draft (D3+D9). The status filter makes Postgres the guard: of
  // two requests at once, only one gets the row back and goes on to send. A
  // failed send returns to `rascunho`, so it can be claimed again. ───
  const { data: tomada, error: erroDaTomada } = await admin
    .from("crm_proposals")
    // `message_id` of an earlier failed attempt would make the cron judge this one by it.
    .update({ status: "enviando", ultima_falha_envio: null, message_id: null })
    .eq("organization_id", authz.org.orgId)
    .eq("id", propostaAlvo.id)
    .eq("status", "rascunho")
    .select("id")
    .maybeSingle();
  if (erroDaTomada) {
    return fail("internal_error", t("Não foi possível enviar."), 500, { requestId });
  }
  if (!tomada) {
    return fail("proposal_context_stale", t("Esta proposta não pode ser enviada neste estado."), 409, { requestId });
  }
  let numeroEAno: { numero: number; ano: number };

  const destinatarioNome = rotuloDoContato(contato, t);

  // M5 — snapshot do modelo/documento usados nesta emissão (spec §5.5:
  // TEMPLATE, PROPOSTA e DOCUMENTO são 3 coisas — o que congela aqui nunca
  // muda depois, mesmo que o modelo evolua). Best-effort: falha ao montar isto
  // nunca pode impedir o envio (mesmo padrão do follow-up, abaixo neste
  // arquivo).
  let templateSnapshot: unknown = null;
  let renderedSnapshot: unknown = null;

  // ─── PDF, upload e envio: qualquer EXCEÇÃO aqui (não só um desfecho de
  // mensagem) também é "falha em qualquer passo" (D3, ponto 3) — sem este
  // try/catch a proposta ficava presa em `enviando` até o cron
  // `proposta-travada` agir, 5 minutos depois, por um erro que já era
  // conhecido no mesmo request. ───
  let pdfPath: string;
  let signedUrl: string;
  let mensagem: Awaited<ReturnType<typeof sendMessageHandler>>;
  try {
    // Reenvio depois de uma falha anterior (D3): o número já foi reservado e
    // RETIDO na volta a rascunho — chamar o contador de novo gastaria outro
    // número a cada tentativa. Numbered only after the claim, inside this `try`,
    // so a failure here also returns the draft.
    numeroEAno =
      propostaAlvo.numero != null && propostaAlvo.ano != null
        ? { numero: propostaAlvo.numero, ano: propostaAlvo.ano }
        : await alocarNumero(admin, { orgId: authz.org.orgId, propostaId: propostaAlvo.id });
    // A montagem do PDF é a MESMA função que a prévia da tela chama
    // (`lib/propostas/pdf-da-proposta.ts`): uma diferença entre o arquivo que
    // o gestor confere e o que o cliente recebe é defeito por construção.
    // Recusa aqui é o caso degenerado que a trava de pendência acima já
    // desarmou — e cai no mesmo "falha em qualquer passo" de sempre, com a
    // proposta voltando a rascunho e o motivo escrito em `ultima_falha_envio`.
    const montagem = await montarPdfDaProposta(admin, authz.org.orgId, propostaAlvo, {
      numero: numeroEAno.numero,
      ano: numeroEAno.ano,
      t,
    });
    if (!montagem.ok) throw new Error(montagem.motivo);
    templateSnapshot = montagem.documento.modelo;
    renderedSnapshot = {
      secoes: montagem.documento.secoes,
      variaveisFaltando: montagem.documento.pendencias,
    };
    const pdfBuffer = montagem.buffer;
    const salvo = await salvarPdfDaProposta(admin, {
      orgId: authz.org.orgId, propostaId: propostaAlvo.id, buffer: pdfBuffer,
    });
    pdfPath = salvo.path;
    signedUrl = salvo.signedUrl;

    // Stored before the send: if the process dies after it, the cron closes the proposal
    // with the same file, recipient and model copy.
    await admin
      .from("crm_proposals")
      .update({
        pdf_path: pdfPath, destinatario_nome: destinatarioNome,
        template_snapshot: templateSnapshot, rendered_snapshot: renderedSnapshot,
      })
      .eq("organization_id", authz.org.orgId)
      .eq("id", propostaAlvo.id);

    await espacarEnvio(conversa.channel_session_id);

    mensagem = await sendMessageHandler(
      admin,
      { organization_id: authz.org.orgId, actor: { type: "user", id: authz.user.id }, requestId, idioma: authz.user.idioma },
      {
        conversation_id: conversa.id,
        type: "document",
        media_url: signedUrl,
        media_mime: "application/pdf",
        // The message row exists before the provider call: this is how `proposta-travada`
        // knows that something left, even if the process died right after.
        metadata: { proposal_id: propostaAlvo.id },
      },
    );

    // O clique no anexo depois (GET /api/v1/messages/[id]/media) só reaproveita
    // uma URL assinada quando a mensagem tem `media_storage_path` — é o único
    // campo que a rota sabe reler. `sendMessageHandler` não aceita esse campo
    // aqui: o PDF vive fora da conversa (bucket `propostas`, não
    // `<org>/<conversationId>/…`), e a checagem de posse dele é para arquivo
    // que UM USUÁRIO anexou de dentro da própria conversa. Por isso é uma
    // segunda escrita, direto na linha, depois que ela já existe.
    await admin
      .from("messages")
      .update({ media_storage_path: pdfPath })
      .eq("organization_id", authz.org.orgId)
      .eq("id", mensagem.id);
  } catch (erro) {
    const { data: revertida } = await admin
      .from("crm_proposals")
      .update({
        status: "rascunho",
        ultima_falha_envio: erro instanceof Error ? erro.message : "Falha desconhecida ao enviar.",
      })
      .eq("organization_id", authz.org.orgId).eq("id", propostaAlvo.id)
      .select("*").single();
    return ok(revertida, { requestId });
  }

  // ─── Desfecho decidido pelo status DEVOLVIDO pela mensagem, nunca pela
  // ausência de exceção (D3 — "pior do que parece") ───
  if (mensagem.status === "failed") {
    const { data: revertida } = await admin
      .from("crm_proposals")
      .update({
        status: "rascunho",
        pdf_path: pdfPath,
        message_id: mensagem.id,
        ultima_falha_envio: mensagem.error_message ?? "Falha desconhecida ao enviar.",
      })
      .eq("organization_id", authz.org.orgId).eq("id", propostaAlvo.id)
      .select("*").single();
    return ok(revertida, { requestId });
  }

  if (mensagem.status === "queued") {
    const { data: emFila } = await admin
      .from("crm_proposals")
      .update({ pdf_path: pdfPath, message_id: mensagem.id })
      .eq("organization_id", authz.org.orgId).eq("id", propostaAlvo.id)
      .select("*").single();
    return ok(emFila, { requestId });
  }

  // sent | delivered | read → enviada de verdade.
  const enviada = await fecharEnvioDaProposta(admin, {
    orgId: authz.org.orgId,
    proposta: { ...propostaAlvo, numero: numeroEAno.numero, ano: numeroEAno.ano },
    messageId: mensagem.id,
    sentAt: new Date().toISOString(),
    actorUserId: authz.user.id,
    temItens: itens.length > 0,
    requestId,
    registro: {
      pdf_path: pdfPath, destinatario_nome: destinatarioNome,
      template_snapshot: templateSnapshot, rendered_snapshot: renderedSnapshot,
    },
  });

  const moedaNoNegocio = proposta.lead_id
    ? await moedaQueFicouNoNegocio(admin, {
        organizationId: authz.org.orgId, leadId: proposta.lead_id, currency: propostaAlvo.moeda,
      })
    : null;

  return ok(moedaNoNegocio ? { ...enviada, moeda_do_negocio: moedaNoNegocio } : enviada, { requestId });
}
