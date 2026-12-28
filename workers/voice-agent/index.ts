/**
 * workers/voice-agent/index.ts
 *
 * Processo persistente (mesmo padrão dos outros workers/ — roda no
 * Dockerfile.voice-agent via tsx, um processo, sem HTTP exposto pra fora).
 *
 * TODA mídia (entrada e saída) vai por AudioSocket (TCP puro,
 * audioSocketBridge.ts), não por RTP/externalMedia/bridge ARI. Motivo:
 * testado ao vivo (28/08) que bridge de mixing do Asterisk nunca relay
 * áudio injetado por um canal externalMedia de volta pro outro membro — só
 * silêncio. Limitação conhecida do chan_rtp/externalMedia pra esse padrão
 * de uso, não bug nosso.
 *
 * Grava em `voice_calls` (provider='sip'), não numa tabela própria —
 * unificada com a chamada de voz por WhatsApp (WaCalls, #628/#697) na
 * migration 0348, porque duas tabelas de chamada que não conversam era o
 * primeiro problema que a triagem do PR #677 apontou. O vocabulário de
 * `status` (starting/ringing/connected/ended) é do binário WaCalls
 * upstream — reaproveitado aqui, não estendido; granularidade extra
 * (no_answer/busy/failed/canceled) vai em `end_reason`, livre de propósito.
 *
 * Dois fluxos:
 *  - SAÍDA (POST /api/v1/calls): originateCall já entrega direto pro
 *    dialplan [voice-agent-out] (context/extension no create, não app) —
 *    esse canal NUNCA passa pela Stasis app deste worker.
 *  - ENTRADA (from-trunk): entra na Stasis só de PASSAGEM — o suficiente
 *    pra resolver org/agente pelo número discado e criar a linha em
 *    voice_calls — e devolve o controle pro dialplan (continueDialplan) rumo
 *    ao [from-trunk-audiosocket], que chama AudioSocket() igual à saída.
 *
 * Os dois fluxos convergem no mesmo lugar: startAudioSocketServer() aceita
 * a conexão TCP, lê o frame de UUID, acha a linha em voice_calls por
 * asterisk_channel_id (== o UUID, de propósito) e sobe UMA
 * AudioSocketCallBridge — não importa se a chamada é de entrada ou saída.
 *
 * O `event_log` ganhou UM tipo nesta fatia (#4365): `voice_call.missed`, quando
 * a RECEBIDA termina tocando sem ninguém atender — ver
 * `lib/voip/evento-de-ligacao-perdida.ts`. É o único fato daqui com consumidor
 * real (o motor de automação); `call.ended`/`call.answered` continuam sem
 * publicação porque nenhum handler em `lib/event-log/register-handlers.ts` os
 * consome — ver nota na migration 0347. Sumarização/sentimento pós-chamada
 * seguem fora do escopo deste esqueleto.
 */

import { idiomaDoTexto, parseAcceptLanguage } from "@/lib/i18n/idiomas";
import net from "node:net";
import { randomUUID } from "node:crypto";
import {
  connectAriEvents,
  hangupChannel,
  setChannelVariable,
  continueDialplan,
  type AriChannel,
  type AriEvent,
} from "@/lib/voip/ariClient";
import { AudioSocketCallBridge } from "./audioSocketBridge";
import { montarAgendaDaVoz } from "./agenda-da-voz";
import { idsDaLinhaDoCanal, uuidDoAudioSocketDeEntrada } from "./canal-de-entrada";
import { createAdminClient } from "@/lib/supabase/admin";
import { getActiveVoiceAgent, getVoiceAgentById } from "@/lib/ai/agents";
import { resolveOrCreateCallerContact, type ContatoDaChamada } from "@/lib/voip/resolve-caller";
import {
  deveRecusarChamada,
  deveRecusarChamadaPessoal,
  END_REASON_CONTACT_BLOCKED,
  END_REASON_CONTACT_PERSONAL,
} from "./recusa-bloqueado";
import { garantirLeadDaConversa } from "@/lib/leads/nascimento-do-lead";
import { buscarConhecimento, resolverAcervoDoAgente } from "@/lib/ai/knowledge/busca";
import { ehOperante } from "@/lib/organizacao/operante";
import { registrarChamadaDeIa } from "@/lib/ai/usage/registrar-chamada";
import { logger } from "@/lib/logger";
import { publicarLigacaoPerdida } from "@/lib/voip/evento-de-ligacao-perdida";
import { destinoProprio } from "./destino-da-voz";
import { playAndHangUp, segurarLinha } from "./linha-viva";
import { linhaDaLigacao } from "./uso-da-sessao";
import { errorSummary } from "@/lib/error-summary";
import {
  failurePhrase,
  handOverFailedCall,
  noticeAudio,
  untilWritten,
  withDeadline,
  type FailedCall,
  type VoiceFailure,
} from "./voice-failure";

const supabaseAdmin = createAdminClient();

const AUDIOSOCKET_PORT = parseInt(process.env.AUDIOSOCKET_PORT ?? "9092", 10);

// ---------- a call that fails before the bridge ----------

const SERVER_FAILED: VoiceFailure = { cause: "server" };

/** Tells the team about a call that never reached the bridge, as soon as the database answers. */
function handOverWhenPossible(uuid: string, failure: VoiceFailure, find: () => Promise<FailedCall | null>) {
  return untilWritten(uuid, async () => {
    const call = await find();
    if (!call) return;
    const { data: org, error } = await supabaseAdmin
      .from("organizations")
      .select("status, locale")
      .eq("id", call.organizationId)
      .maybeSingle();
    if (error) throw error;
    if (!ehOperante(org?.status)) return;
    await handOverFailedCall(supabaseAdmin, { ...call, language: idiomaDoTexto(org?.locale) }, failure);
  });
}

/**
 * The call of a line, or `null` when there is nothing to tell: no such call, declined by a person, or
 * registered already as failed (`handleStasisStart` hands that one over).
 */
async function callOfTheLine(uuid: string): Promise<FailedCall | null> {
  const { data: row, error } = await supabaseAdmin
    .from("voice_calls")
    .select("id, organization_id, contact_id, status, end_reason")
    .eq("asterisk_channel_id", uuid)
    .maybeSingle();
  if (error) throw error;
  if (!row || (row.status === "ended" && row.end_reason !== "timeout")) return null;
  return { organizationId: row.organization_id, callId: row.id, contactId: row.contact_id ?? null };
}

// ---------- Stasis (só ENTRADA, só de passagem) ----------

/** Longest the caller hears it ringing while the database does not answer. */
const RINGING_DEADLINE_MS = 10_000;

/** Lines whose call could not be registered: they are answered with the notice, never with the AI. */
const unregisteredLines = new Set<string>();

interface IncomingCall {
  channel: AriChannel;
  /** `voice_calls.id`, chosen here: repeating an insert whose answer was lost is a duplicate, not a second call. */
  id: string;
  audioSocketUuid: string;
  receivedAt: string;
  /** The row exists: what is still missing (the lead) does not stop the AI from answering. */
  written: boolean;
  /** Given up, the caller gets the notice: an attempt still on its way must not make it ring. */
  abandoned: boolean;
  /** The caller hung up with the row still on its way: it is closed as soon as it is written. */
  hungUp: boolean;
}

/** The incoming calls whose row is on its way to the database. */
const registering = new Map<string, IncomingCall>();

/**
 * Exportada para o teste do fio (`fio-recusa-bloqueado.test.ts`) provar que
 * este caminho USA `deveRecusarChamada` — função pura órfã não conta como
 * implementação.
 */
export async function handleStasisStart(event: AriEvent) {
  const channel = event.channel;
  if (!channel) return;

  const incoming: IncomingCall = {
    channel,
    id: randomUUID(),
    audioSocketUuid: uuidDoAudioSocketDeEntrada(channel.id),
    receivedAt: new Date().toISOString(),
    written: false,
    abandoned: false,
    hungUp: false,
  };
  const { audioSocketUuid } = incoming;
  registering.set(audioSocketUuid, incoming);
  const registered = registerIncomingCall(incoming).finally(() => registering.delete(audioSocketUuid));
  let call: FailedCall | null | undefined;
  try {
    call = await withDeadline(registered, RINGING_DEADLINE_MS);
  } catch (err) {
    console.error(`[voice-agent] registro da chamada de entrada incompleto: ${errorSummary(err)}`);
    // Hanging up here is a cut without a word. The line goes on to the AudioSocket, which plays the
    // notice; the call is registered, and the team told, when the database answers.
    if (!incoming.written) {
      incoming.abandoned = true;
      unregisteredLines.add(audioSocketUuid);
      void handOverWhenPossible(audioSocketUuid, SERVER_FAILED, () => registerIncomingCall(incoming, { failed: true }));
    }
  }
  if (call === null) {
    await hangupChannel(channel.id, "normal");
    return;
  }

  // audioSocketUuid é o asterisk_channel_id gravado em `registerIncomingCall` —
  // vai como UUID do AudioSocket (mesmo padrão da saída), pra
  // handleAudioSocketConnection achar a linha certa assim que a conexão TCP chegar.
  await setChannelVariable(channel.id, "AUDIOSOCKET_UUID", audioSocketUuid);
  await continueDialplan(channel.id, "from-trunk-audiosocket", "s", 1);
}

/**
 * Writes the incoming call. `null` = the line is to be hung up (number of nobody, refused contact).
 * Throws when the database does not answer. `failed`: registered afterwards, already over.
 */
async function registerIncomingCall(incoming: IncomingCall, { failed = false } = {}): Promise<FailedCall | null> {
  const { channel, id, audioSocketUuid, receivedAt } = incoming;
  // chamada de entrada: resolve o tenant pelo número discado (phone_numbers)
  const dialedNumber = channel.dialplan?.exten ?? "unknown";
  const routing = await resolveInboundNumber(dialedNumber);
  if (!routing) {
    console.error(`[voice-agent] canal ${channel.id}: número discado não mapeado em phone_numbers`);
    return null;
  }

  const callerNumber = channel.caller?.number ?? "unknown";

  // Identificador de ligações: acha (ou cria) o contato pelo número de quem
  // liga, com o bloqueio lido na mesma consulta. Não bloqueia a chamada se
  // falhar — o pior caso é a tela mostrar só o número, igual antes desta
  // função existir. Fail-open: erro de leitura loga e segue,
  // nunca recusa no escuro.
  let contatoDeQuemLiga: ContatoDaChamada | null = null;
  try {
    contatoDeQuemLiga = await resolveOrCreateCallerContact(
      supabaseAdmin,
      routing.organization_id,
      callerNumber,
    );
  } catch (err) {
    // Later there is no hurry: a handover that opens the customer is worth another attempt.
    if (failed) throw err;
    console.error(`[voice-agent] canal ${channel.id}: falha ao resolver o contato de quem liga: ${errorSummary(err)}`);
  }
  const callerContactId = contatoDeQuemLiga?.id ?? null;

  // BLOQUEADO NA LIGAÇÃO É RECUSADO: depois do contato resolvido,
  // antes do insert, antes do dialplan e antes da IA. Grava a linha já
  // encerrada (rastreável no histórico como Cancelada) e
  // desliga — sem negócio, sem IA, sem tocar, sem alerta.
  // SABOTAGEM DO FIO: remover a chamada a `deveRecusarChamada` abaixo (manter
  // a função pura existindo mas sem uso) = teste do fio vermelho.
  if (deveRecusarChamada(contatoDeQuemLiga?.is_blocked)) {
    const agora = new Date().toISOString();
    const { error: refuseError } = await supabaseAdmin.from("voice_calls").insert({
      organization_id: routing.organization_id,
      provider: "sip",
      direction: "inbound",
      status: "ended",
      end_reason: END_REASON_CONTACT_BLOCKED,
      peer_phone: callerNumber,
      contact_id: callerContactId,
      asterisk_channel_id: randomUUID(),
      started_at: agora,
      answered_at: null,
      ended_at: agora,
    });
    if (refuseError) {
      console.error(`[voice-agent] falha ao gravar recusa de bloqueado: ${errorSummary(refuseError)}`);
    } else {
      console.info(`[voice-agent] chamada recusada de bloqueado`);
    }
    return null;
  }

  // PESSOAL NA LIGAÇÃO É RECUSADO COMO BLOQUEADO (spec 21, etapa 14 —
  // critério 11): depois do contato resolvido, antes do insert, antes do
  // dialplan e antes da IA. Grava a linha já encerrada (ESCONDIDA do
  // histórico, como a mensagem — volta ao desmarcar) e desliga — sem negócio,
  // sem IA, sem tocar, sem alerta. `end_reason` próprio, nunca o de bloqueio.
  // SABOTAGEM DO FIO: remover a chamada a `deveRecusarChamadaPessoal` abaixo
  // (manter a função pura existindo mas sem uso) = teste do fio vermelho.
  if (deveRecusarChamadaPessoal(contatoDeQuemLiga?.is_personal)) {
    const agora = new Date().toISOString();
    const { error: refuseError } = await supabaseAdmin.from("voice_calls").insert({
      organization_id: routing.organization_id,
      provider: "sip",
      direction: "inbound",
      status: "ended",
      end_reason: END_REASON_CONTACT_PERSONAL,
      peer_phone: callerNumber,
      contact_id: callerContactId,
      asterisk_channel_id: randomUUID(),
      started_at: agora,
      answered_at: null,
      ended_at: agora,
    });
    if (refuseError) {
      console.error(`[voice-agent] falha ao gravar recusa de pessoal: ${errorSummary(refuseError)}`);
    } else {
      console.info(`[voice-agent] chamada recusada de pessoal`);
    }
    return null;
  }

  // channel.id é o identificador NATIVO do canal no Asterisk (formato
  // "<epoch>.<sequencia>", ex.: "1789081888.0") — válido pras chamadas REST
  // do ARI (hangup/setChannelVariable/continueDialplan), mas NAO é um UUID:
  // app_audiosocket.c rejeita com "Failed to parse UUID" se receber isto
  // (visto ao vivo, toda chamada de entrada). Na SAÍDA isso nunca aparece
  // porque lá QUEM escolhe channel.id somos nós (route.ts gera o UUID e
  // passa em `channelId` pro ARI no originate) — na ENTRADA o Asterisk já
  // criou o canal, com o id dele, antes deste código rodar. Por isso aqui
  // se usa um UUID SEPARADO só pra correlação do AudioSocket/voice_calls;
  // as chamadas ARI continuam endereçando o canal por channel.id. Ele é
  // DERIVADO do channel.id, não sorteado: é assim que o ChannelDestroyed
  // reencontra esta linha quando o AudioSocket nunca conecta (canal-de-entrada.ts).

  if (incoming.abandoned && !failed) throw new Error("a chamada já foi dada como falhada");
  const { data: callRow, error } = await supabaseAdmin
    .from("voice_calls")
    .insert({
      id,
      organization_id: routing.organization_id,
      provider: "sip",
      direction: "inbound",
      ...(failed ? { status: "ended", end_reason: "failed", ended_at: receivedAt } : { status: "ringing" }),
      peer_phone: callerNumber,
      contact_id: callerContactId,
      // #6777: o agente escolhido no número da Telefonia vale já na entrada;
      // nulo cai no agente ativo da org em handleAudioSocketConnection.
      ai_agent_id: routing.default_ai_agent_id,
      asterisk_channel_id: audioSocketUuid,
      started_at: receivedAt,
    })
    .select()
    .single();

  if ((error || !callRow) && !(failed && error?.code === "23505")) {
    throw error ?? new Error("falha ao criar voice_calls pra chamada de entrada");
  }
  incoming.written = true;
  if (incoming.hungUp) void closeUnanswered(channel.id);

  // A ligação é uma demanda nova, igual a uma mensagem de WhatsApp: sem isto,
  // quem liga e não é atendido fica de fora do funil e do radar de risco (os
  // dois trabalham sobre crm_leads, não sobre voice_calls). Idempotente por
  // contato — reusa o mesmo mecanismo do WhatsApp (nascimento-do-lead.ts),
  // só troca o rótulo/source de origem. Best-effort: não derruba a ligação.
  if (callerContactId) {
    try {
      const nascimento = await garantirLeadDaConversa(supabaseAdmin, {
        organizationId: routing.organization_id,
        contactId: callerContactId,
        conversationId: id,
        nomeDoContato: channel.caller?.name ?? null,
        origem: { rotulo: "telefone", source: "voip", motivo: "primeira ligação recebida" },
      });
      if (!nascimento.criado) {
        console.info(`[voice-agent] lead não criado para a chamada ${id}: ${nascimento.motivo}`);
      }
    } catch (err) {
      console.error(`[voice-agent] falha ao garantir lead da chamada ${id}: ${errorSummary(err)}`);
    }
  }

  return { organizationId: routing.organization_id, callId: id, contactId: callerContactId };
}

type RoteamentoInbound = {
  organization_id: string;
  routing_mode: "ai" | "human" | "ai_then_human";
  default_ai_agent_id: string | null;
  fallback_user_id: string | null;
};

async function resolveInboundNumber(dialedNumber: string): Promise<RoteamentoInbound | null> {
  // Trunks de DID único mandam a extensão "s" no Request-URI em vez dos
  // dígitos do número discado (ver extensions.conf, contexto [from-trunk] —
  // "extension not found" antes desta função nem rodar era o sintoma).  Sem
  // DNIS real não dá pra saber QUAL número foi discado — mas com exatamente
  // UM número ativo cadastrado não tem ambiguidade nenhuma: só pode ser ele.
  // Se um dia existir mais de um, isto recusa (ambíguo) em vez de adivinhar.
  if (dialedNumber === "s") {
    const { data, error } = await supabaseAdmin
      .from("phone_numbers")
      .select("organization_id, routing_mode, default_ai_agent_id, fallback_user_id")
      .eq("is_active", true)
      .limit(2);
    if (error) throw error;
    if (!data || data.length !== 1) {
      console.error(
        `[voice-agent] extensão "s" (trunk de DID único) só resolve com exatamente 1 número ativo — achei ${data?.length ?? 0}`,
      );
      return null;
    }
    return data[0] as RoteamentoInbound;
  }

  const { data, error } = await supabaseAdmin
    .rpc("fn_resolve_inbound_number", { p_number: dialedNumber })
    .single();
  // PGRST116 = no rows: the database answered, and the number belongs to nobody.
  if (error && error.code !== "PGRST116") throw error;
  if (!data) return null;
  return data as RoteamentoInbound;
}

// ---------- AudioSocket (entrada E saída convergem aqui) ----------

interface ActiveAudioSocketCall {
  bridge: AudioSocketCallBridge;
  callRowId: string;
  organizationId: string;
  agentId: string;
  contactId: string | null;
  answeredAt: string;
  transcript: { speaker: string; text: string; ts: string }[];
  /** The voice could not go on: the call list shows it as failed, not as ended by a person. */
  failed?: boolean;
}
const activeAudioSocketCalls = new Map<string, ActiveAudioSocketCall>(); // key = uuid (== voice_calls.asterisk_channel_id)

function bytesToUuid(buf: Buffer): string {
  const hex = buf.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function appendAudioSocketTranscriptTurn(uuid: string, turn: { speaker: string; text: string }) {
  const call = activeAudioSocketCalls.get(uuid);
  if (!call) return;
  call.transcript.push({ ...turn, ts: new Date().toISOString() });
}

/** Ends of calls still on their way to the database: a stop waits for them. */
const finalizing = new Set<Promise<void>>();

function finalizeAudioSocketCall(uuid: string): Promise<void> {
  const done = writeEndOfCall(uuid).finally(() => finalizing.delete(done));
  finalizing.add(done);
  return done;
}

async function writeEndOfCall(uuid: string) {
  const call = activeAudioSocketCalls.get(uuid);
  if (!call) return;
  activeAudioSocketCalls.delete(uuid);

  const endedAt = new Date();
  // duration_ms não é generated column em voice_calls (era em crm_calls) —
  // calcula na mão a partir do answered_at que a gente mesmo gravou.
  const durationMs = endedAt.getTime() - new Date(call.answeredAt).getTime();

  // Nothing else closes an answered call: `recover-stuck-calls` does not touch `connected`.
  const closed = untilWritten(call.callRowId, async () => {
    const { error } = await supabaseAdmin
      .from("voice_calls")
      .update({
        status: "ended",
        end_reason: call.failed ? "failed" : "user_ended",
        ended_at: endedAt.toISOString(),
        duration_ms: durationMs,
        transcript: call.transcript,
      })
      .eq("organization_id", call.organizationId)
      .eq("id", call.callRowId);
    if (error) throw error;
  });

  // ─── O uso da sessão vai para `llm_calls` ───────────────────────────────
  //
  // Sem isto a voz — o gasto mais caro por minuto do produto — não aparecia
  // em Uso de IA. Tokens medidos pela própria OpenAI (`response.done`), duração
  // da ligação em `latency_ms`, custo nulo por limitação declarada (tarifa de
  // áudio fora do catálogo — ver `./uso-da-sessao.ts`). Nunca lança.
  const sessao = call.bridge.usoDaSessao();
  await registrarChamadaDeIa(
    supabaseAdmin,
    linhaDaLigacao({
      organizationId: call.organizationId,
      agentId: call.agentId,
      contactId: call.contactId,
      modelo: sessao.modelo,
      uso: sessao.uso,
      duracaoMs: durationMs,
      erro: sessao.erro,
    }),
  );
  logger.info("[voice-agent] uso da ligação registrado", {
    organization_id: call.organizationId,
    call_id: call.callRowId,
    model: sessao.modelo,
    respostas: sessao.uso.respostas,
    entrada_audio: sessao.uso.entradaAudio,
    entrada_texto: sessao.uso.entradaTexto,
    entrada_cache: sessao.uso.entradaCache,
    saida_audio: sessao.uso.saidaAudio,
    saida_texto: sessao.uso.saidaTexto,
    duracao_ms: durationMs,
  });
  await closed;
}

/**
 * Prazo da fase de leitura no banco ao atender uma ligação de voz (#6799).
 *
 * A linha já recebe silêncio a cada 20 ms enquanto o banco responde (#6796),
 * então banco lento não é mais cortado pelo `AudioSocket()` do Asterisk; mas
 * banco travado (conexão aceita e resposta que não vem) deixaria quem liga em
 * silêncio até o limite do fetch do Node (~300 s no undici, não medido neste
 * caminho). 5 s dá folga sobre a leitura normal (centenas de ms; os testes
 * cobrem até 1 s de banco lento) e encerra a ligação bem antes de quem chamou
 * desistir ou de o fetch estourar.
 */
export const PRAZO_DA_LEITURA_NO_BANCO_MS = 5_000;

const PRAZO_VENCIDO = Symbol("prazo-vencido-da-leitura-no-banco");

/** Marca do prazo compartilhada entre o temporizador e a fase de leitura. */
type FaseDeLeituraNoBanco = {
  prazoVencido: boolean;
  /** What is already known of the call if it fails half way: whose it is and how to speak to the customer. */
  callRow?: Record<string, unknown>;
  locale?: Promise<string | null>;
  /** The claim was sent. If the call fails after that, the row may say `connected` with nobody on it. */
  claimed?: boolean;
};

/**
 * Corre a fase de banco contra o temporizador do prazo. Quem lê recebe a fase
 * para parar entre uma ida e outra quando o prazo estourar: não abre a ponte
 * nem grava o claim depois de a ligação já ter sido encerrada. A rejeição de
 * uma leitura que chegue atrasada é consumida pela própria corrida.
 */
async function comPrazoDaLeituraNoBanco<T>(
  uuid: string,
  fase: FaseDeLeituraNoBanco,
  ler: (fase: FaseDeLeituraNoBanco) => Promise<T | null | undefined>,
): Promise<T | VoiceFailure | null | undefined> {
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const prazo = new Promise<typeof PRAZO_VENCIDO>((resolve) => {
    temporizador = setTimeout(() => {
      fase.prazoVencido = true;
      resolve(PRAZO_VENCIDO);
    }, PRAZO_DA_LEITURA_NO_BANCO_MS);
  });
  try {
    const resultado = await Promise.race([ler(fase), prazo]);
    if (resultado === PRAZO_VENCIDO) {
      console.warn(
        `[audiosocket] prazo do banco ao atender ${uuid} (${PRAZO_DA_LEITURA_NO_BANCO_MS} ms) — encerrando`,
      );
      return SERVER_FAILED;
    }
    return resultado;
  } finally {
    clearTimeout(temporizador);
  }
}

/** Calls being answered: a stop waits for them too, so none is left `connected`. */
const answering = new Set<Promise<unknown>>();

/**
 * Atende o AudioSocket. Segura a linha com silêncio enquanto o banco responde
 * (a ponte assume o silêncio quando nasce), aplica o prazo da leitura no banco
 * (#6799) e contém a falha: uma exceção aqui encerra ESTA ligação, não o
 * processo com todas as outras.
 *
 * A call that cannot be answered ends like one that fails in the bridge: the customer hears the
 * notice and the team gets the handover.
 */
export async function handleAudioSocketConnection(socket: net.Socket, uuid: string, leftover: Buffer) {
  const soltarLinha = segurarLinha(socket);
  const fase: FaseDeLeituraNoBanco = { prazoVencido: false };
  try {
    let failure: VoiceFailure | null = SERVER_FAILED;
    if (!unregisteredLines.delete(uuid)) {
      const attempt = atenderAudioSocket(socket, uuid, leftover, fase).catch((err: unknown) => {
        console.error(`[audiosocket] falha ao atender ${uuid}: ${errorSummary(err)}`);
        return SERVER_FAILED;
      });
      answering.add(attempt);
      failure = await attempt.finally(() => answering.delete(attempt));
    }
    if (!failure) return;
    void handOverWhenPossible(uuid, failure, async () => {
      const call = await callOfTheLine(uuid);
      // Past the deadline, whoever sent the claim undoes it (`prepararAtendimento`).
      if (call && fase.callRow && fase.claimed && !fase.prazoVencido) await desfazerAtendimentoSemPonte(fase.callRow);
      return call;
    });

    const notice = await noticeAudio(async () => {
      const language = parseAcceptLanguage(await fase.locale);
      // Without the language, the tones: a phrase in the wrong one says less than they do.
      if (!fase.callRow || !language) return null;
      return failurePhrase(supabaseAdmin, fase.callRow.organization_id as string, language);
    });
    soltarLinha();
    await playAndHangUp(socket, notice);
  } finally {
    soltarLinha();
  }
}

/** Resolves with what went wrong, when the customer is still on the line and has to be told. */
async function atenderAudioSocket(
  socket: net.Socket,
  uuid: string,
  leftover: Buffer,
  fase: FaseDeLeituraNoBanco,
): Promise<VoiceFailure | null> {
  const preparo = await comPrazoDaLeituraNoBanco(uuid, fase, () => prepararAtendimento(socket, uuid, fase));
  if (!preparo) return null;
  if ("cause" in preparo) return preparo;
  const { callRow, agent, locale, answeredAt, contactIdDaChamada, knowledgeSourceIdsPromise } = preparo;

  // `null`: not known, or without a phrase in it. The customer then hears the tones, never the product's default.
  const language = parseAcceptLanguage(locale);

  const bridge = new AudioSocketCallBridge(socket, {
    callId: callRow.id,
    organizationId: callRow.organization_id,
    agentInstructions: agent.systemPrompt,
    voice: agent.voice,
    voiceSpeed: agent.voiceSpeed,
    voiceModel: agent.voiceModel,
    // Idioma da transcrição (#6030): lido na fase de banco, já dentro do prazo.
    // `null` quando a leitura falhou — the service detects it.
    locale,
    apiKey: agent.apiKey,
    onTranscriptTurn: (turn) => appendAudioSocketTranscriptTurn(uuid, turn),
    onCallEnded: () => finalizeAudioSocketCall(uuid),
    onVoiceFailed: (failure) => {
      const call = activeAudioSocketCalls.get(uuid);
      if (call) call.failed = true;
      void untilWritten(callRow.id, () =>
        handOverFailedCall(
          supabaseAdmin,
          { organizationId: callRow.organization_id, callId: callRow.id, contactId: contactIdDaChamada, language: idiomaDoTexto(locale) },
          failure,
        ),
      );
    },
    failureAudio: async () => (language ? failurePhrase(supabaseAdmin, callRow.organization_id, language) : null),
    // Recebida: quem atende fala primeiro. Feita por nós: quem atende diz "alô".
    falaPrimeiro: callRow.direction === "inbound",
    knowledgeSourceIdsPromise,
    searchKnowledge: async (pergunta: string) => {
      const knowledgeSourceIds = await knowledgeSourceIdsPromise;
      if (knowledgeSourceIds.length === 0) return { trechos: [] };
      const resultado = await buscarConhecimento(supabaseAdmin, {
        organizationId: callRow.organization_id,
        knowledgeSourceIds,
        pergunta,
        topK: agent.ragTopK,
        limiar: agent.ragSimilarityThreshold,
      });
      return { trechos: resultado.trechos };
    },
    // A AGENDA desta ligação (#4221). O bridge não conhece Supabase nem
    // tabela: ele recebe as cinco operações prontas, ligadas ao handler de
    // verdade da tool de texto (lib/mcp/tools/agendamento.ts) por
    // `montarAgendaDaVoz`, com a organização e o contato DESTA linha.
    //
    // Duas condições, e as duas fecham: a opção "Agenda na ligação" da aba Voz
    // (`config.agenda_na_ligacao`, desligada de fábrica) e um contato
    // identificado — sem ele não há para quem marcar. Faltando qualquer uma,
    // a agenda nem é oferecida: ferramenta que não existe não é declarada.
    ...(agent.agendaNaLigacao && contactIdDaChamada
      ? {
          agenda: montarAgendaDaVoz({
            supabase: supabaseAdmin,
            organizationId: callRow.organization_id,
            callId: callRow.id,
            agentId: agent.id,
            contactId: contactIdDaChamada,
            idioma: language,
          }),
        }
      : {}),
  });

  activeAudioSocketCalls.set(uuid, {
    bridge,
    callRowId: callRow.id,
    organizationId: callRow.organization_id,
    agentId: agent.id,
    contactId: contactIdDaChamada,
    answeredAt,
    transcript: [],
  });

  // Se algum byte de áudio já chegou GRUDADO no mesmo pacote TCP do frame de
  // UUID (TCP é stream contínuo, não datagramas), reinjeta no socket depois
  // que o listener do bridge já está montado (constructor roda síncrono acima).
  if (leftover.length > 0) socket.emit("data", leftover);
  return null;
}

/**
 * A fase de LEITURA no banco do atendimento (#6799): tudo que precisa ser lido
 * antes de abrir a ponte e a sessão. Devolve valor falso (`null`/`undefined`)
 * quando a ligação já foi encerrada (recusa, org suspensa, claim perdido) ou
 * quando o prazo estourou — nesse caso para entre as idas ao banco, sem abrir a
 * ponte e sem gravar o claim depois do encerramento. Returns a `VoiceFailure`
 * when the customer is still on the line and there is nobody to answer.
 */
async function prepararAtendimento(
  socket: net.Socket,
  uuid: string,
  fase: FaseDeLeituraNoBanco,
) {
  const { data: callRow, error } = await supabaseAdmin
    .from("voice_calls")
    .select("*")
    .eq("asterisk_channel_id", uuid)
    .single();
  if (fase.prazoVencido) return null;

  if (error || !callRow) {
    console.error(`[audiosocket] uuid ${uuid} não corresponde a nenhuma voice_calls — encerrando: ${errorSummary(error)}`);
    return SERVER_FAILED;
  }
  fase.callRow = callRow;

  // Recusada pela tela enquanto tocava (`lib/voip/recusar-chamada-sip.ts`): a
  // linha já está `ended`. Fechar o socket devolve o canal ao dialplan, que
  // desliga (`Hangup()` em [from-trunk-audiosocket]) — sem abrir a sessão de IA,
  // que é paga por minuto, e sem regravar a linha como `connected`.
  // SABOTAGEM: remover este bloco = o caso "recusada" de fio-recusada-pela-tela fica vermelho.
  if (callRow.status === "ended") {
    console.info(`[audiosocket] chamada ${callRow.id} já encerrada (${callRow.end_reason ?? "sem motivo"}) — desligando`);
    socket.end();
    return;
  }

  // O idioma ATIVO da organização (#6030) — o mesmo `organizations.locale` que
  // o agente de texto e os avisos já usam. Lido AQUI, em paralelo com o status
  // da organização, o agente e o claim do `connected` que já acontecem abaixo:
  // é uma ida ao banco que corre junto, não uma espera antes de abrir o
  // WebSocket da OpenAI (o bridge abre o WS no construtor e só usa o locale no
  // `session.update`). É aguardado logo antes do claim, para que o claim seja a
  // ÚLTIMA espera da fase de banco (#6799): depois dele não sobra espera em que
  // o prazo possa vencer com a linha já gravada como `connected`.
  // Falha de leitura não derruba a ligação: the transcription goes without a
  // language and the service detects it.
  const localeDaLigacao = (async (): Promise<string | null> => {
    try {
      const { data: orgDoIdioma, error: localeErr } = await supabaseAdmin
        .from("organizations")
        .select("locale")
        .eq("id", callRow.organization_id)
        .maybeSingle();
      if (localeErr) {
        console.warn(
          `[audiosocket] locale da org ${callRow.organization_id} não lido — transcrição sem idioma fixo: ${errorSummary(localeErr)}`,
        );
        return null;
      }
      return (orgDoIdioma?.locale as string | null | undefined) ?? null;
    } catch (err) {
      console.warn(
        `[audiosocket] locale da org ${callRow.organization_id} não lido — transcrição sem idioma fixo: ${errorSummary(err)}`,
      );
      return null;
    }
  })();
  fase.locale = localeDaLigacao;

  // Organização parada (suspensa, redigida, arquivada) não atende por voz: a
  // sessão em tempo real é o gasto mais caro por minuto do produto. Falha de
  // leitura também encerra — sem saber o status, não se abre a sessão paga.
  const { data: org, error: orgErr } = await supabaseAdmin
    .from("organizations")
    .select("status")
    .eq("id", callRow.organization_id)
    .maybeSingle();
  if (fase.prazoVencido) return null;
  if (orgErr) {
    console.error(`[audiosocket] status da org ${callRow.organization_id} não lido: ${errorSummary(orgErr)}`);
    return SERVER_FAILED;
  }
  if (!ehOperante(org?.status)) {
    console.warn(`[audiosocket] voz_org_suspensa org ${callRow.organization_id} — encerrando`);
    socket.end();
    return;
  }

  // Agente da ligação (#6029): `voice_calls.ai_agent_id` manda quando aponta
  // para um agente de voz da mesma organização; nulo, inválido, de outra org,
  // de outro canal ou inativo cai no ativo da organização, como antes.
  const aiAgentId = typeof callRow.ai_agent_id === "string" ? callRow.ai_agent_id.trim() : "";
  let agent = aiAgentId ? await getVoiceAgentById(callRow.organization_id, aiAgentId) : null;
  if (fase.prazoVencido) return null;
  if (aiAgentId && !agent) {
    console.warn(
      `[audiosocket] agente de voz ${aiAgentId} não serve pra org ${callRow.organization_id} — usando o agente ativo`,
    );
  }
  if (!agent) {
    agent = await getActiveVoiceAgent(callRow.organization_id);
    if (fase.prazoVencido) return null;
  }
  if (!agent) {
    console.error(`[audiosocket] nenhum agente de voz ativo pra org ${callRow.organization_id}`);
    // The two searches above answer the same without an agent and without a database. The team is told
    // to publish an agent only when the database is there to say that none exists.
    const { error: stopped } = await supabaseAdmin
      .from("organizations")
      .select("id")
      .eq("id", callRow.organization_id)
      .maybeSingle();
    return stopped ? SERVER_FAILED : ({ cause: "no_agent" } satisfies VoiceFailure);
  }

  // Mesmo acervo que o agente de texto (WhatsApp) já usa — reaproveita
  // resolverAcervoDoAgente/buscarConhecimento em vez de reimplementar RAG
  // pro canal de voz. NÃO aguardado aqui: dispara em paralelo com a abertura
  // do WebSocket da OpenAI dentro do bridge (linha abaixo) -- antes disto
  // rodava em série (aguardado ANTES de sequer abrir o WS), e a soma dos
  // dois round-trips era exatamente a demora sentida antes da IA "notar" que
  // o cliente já estava falando (ver AudioSocketCallContext.knowledgeSourceIdsPromise).
  const knowledgeSourceIdsPromise = resolverAcervoDoAgente(
    supabaseAdmin,
    callRow.organization_id,
    agent.id,
  ).catch((err) => {
    console.error(`[audiosocket] falha ao resolver acervo do agente de voz: ${errorSummary(err)}`);
    return [] as string[];
  });

  // O `connected` é um claim: só vale sobre linha que ainda toca. Sem o filtro
  // de status, a recusa pela tela que chega entre a leitura acima e esta escrita
  // era sobrescrita, e a IA atendia a ligação recusada. Antes do bridge, para a
  // sessão paga nem abrir quando o claim perde.
  const locale = await localeDaLigacao;
  if (fase.prazoVencido) return null;
  if (socket.destroyed || socket.readableEnded || socket.writableEnded) {
    // Nobody to answer. The ringing call is closed here too, in case the channel's own event never comes.
    void closeUnanswered(uuid, "caller hung up before the answer");
    return null;
  }

  const answeredAt = new Date().toISOString();
  fase.claimed = true;
  const { data: atendida, error: claimErr } = await supabaseAdmin
    .from("voice_calls")
    .update({ status: "connected", answered_at: answeredAt, handled_by: "ai" })
    .eq("id", callRow.id)
    .in("status", ["starting", "ringing"])
    .select("id");
  if (fase.prazoVencido) {
    // O claim já tinha saído para o banco quando o prazo venceu e o socket foi
    // encerrado: se ele pegou, a linha ficou `connected` sem ponte, e nada mais
    // a fecharia (o ChannelDestroyed só casa `ringing`; o recover-stuck-calls
    // não toca em `connected`).
    // An error does not say it did not: the answer may have been lost after the write.
    if (claimErr || (atendida && atendida.length > 0)) await untilWritten(callRow.id, () => desfazerAtendimentoSemPonte(callRow));
    return null;
  }
  if (claimErr) {
    console.error(`[audiosocket] falha ao marcar chamada ${callRow.id} como atendida: ${errorSummary(claimErr)}`);
    return SERVER_FAILED;
  }
  if (!atendida || atendida.length === 0) {
    console.info(`[audiosocket] chamada ${callRow.id} deixou de tocar antes do atendimento — desligando`);
    socket.end();
    return;
  }

  // The caller may hang up while the database processes the claim.
  if (socket.destroyed || socket.readableEnded || socket.writableEnded) {
    // Nobody is left on the line, and the bridge would wait for a `close` that has already gone by.
    void untilWritten(callRow.id, () => desfazerAtendimentoSemPonte(callRow));
    return null;
  }

  // Quem está sendo atendido nesta linha. É daqui — e só daqui — que saem o
  // contato das tools de agenda e o `contact_id` de qualquer marcação.
  const contactIdDaChamada = (callRow.contact_id as string | null | undefined) ?? null;

  return { callRow, agent, locale, answeredAt, contactIdDaChamada, knowledgeSourceIdsPromise };
}

/**
 * Undo the `connected` claim when the database deadline expires (#6799) or
 * the caller disconnects before the voice bridge opens. Record the call as
 * unanswered (`timeout`), matching ChannelDestroyed if the claim had not won.
 *
 * The `status = 'connected'` filter makes this idempotent. Publish the missed
 * call event only if this update matches the row, because the event insert
 * has no unique key.
 *
 * Throws when the database refuses it: whoever calls repeats it (`untilWritten`), because nothing else
 * would close the call.
 */
async function desfazerAtendimentoSemPonte(callRow: Record<string, unknown>) {
  const { data: desfeita, error } = await supabaseAdmin
    .from("voice_calls")
    .update({
      status: "ended",
      end_reason: "timeout",
      ended_at: new Date().toISOString(),
      answered_at: null,
      // O claim grava `ai`; o valor de antes é o da linha lida no início da fase
      // (a ligação feita daqui já nasce com `handled_by` próprio).
      handled_by: callRow.handled_by ?? null,
    })
    .eq("id", callRow.id as string)
    .eq("status", "connected")
    .select("id");
  if (error) throw error;
  if (!desfeita || desfeita.length === 0) return;
  console.info(`[audiosocket] chamada ${callRow.id} marcada sem resposta (ponte de voz não abriu)`);

  if (callRow.direction !== "inbound") return;
  await publicarLigacaoPerdida(supabaseAdmin, {
    organizationId: callRow.organization_id as string,
    callId: callRow.id as string,
    contactId: (callRow.contact_id as string | null) ?? null,
    peerPhone: (callRow.peer_phone as string | null) ?? null,
    endReason: "timeout",
  });
}

/** Lines that connected and have not said which call they are. A stop drops them: nobody would answer. */
const unidentifiedLines = new Set<net.Socket>();

function startAudioSocketServer() {
  const server = net.createServer((socket) => {
    let recvBuffer = Buffer.alloc(0);
    unidentifiedLines.add(socket);
    socket.once("close", () => unidentifiedLines.delete(socket));

    const onFirstData = (chunk: Buffer) => {
      recvBuffer = Buffer.concat([recvBuffer, chunk]);
      if (recvBuffer.length < 3) return;

      const type = recvBuffer[0] ?? 0;
      const len = recvBuffer.readUInt16BE(1);
      if (recvBuffer.length < 3 + len) return; // frame de UUID incompleto, espera mais

      socket.off("data", onFirstData);
      unidentifiedLines.delete(socket);

      if (type !== 0x01) {
        console.error(`[audiosocket] primeiro frame não é UUID (tipo 0x${type.toString(16)}) — fechando`);
        socket.end();
        return;
      }

      const uuid = bytesToUuid(recvBuffer.subarray(3, 3 + len));
      const leftover = recvBuffer.subarray(3 + len);
      void handleAudioSocketConnection(socket, uuid, leftover);
    };

    socket.on("data", onFirstData);
    socket.on("error", (err) => console.error(`[audiosocket] erro antes do UUID: ${errorSummary(err)}`));
  });

  server.listen(AUDIOSOCKET_PORT, () => {
    console.info(`[audiosocket] servidor TCP escutando na porta ${AUDIOSOCKET_PORT}`);
  });
  return server;
}

// ---------- stop (SIGTERM / SIGINT) ----------

/** Under the 5 s `pnpm exec` allows before killing the process, and Docker's default 10 s. */
const SHUTDOWN_DEADLINE_MS = 4_000;

/** Ends every call in progress the same way a hung-up line ends, marked as failed. */
async function closeActiveCalls(): Promise<void> {
  for (const [uuid, call] of [...activeAudioSocketCalls]) {
    call.failed = true;
    void finalizeAudioSocketCall(uuid).catch((err: unknown) =>
      console.error(`[voice-agent] call=${call.callRowId} not closed on stop: ${errorSummary(err)}`),
    );
    call.bridge.close();
  }
  await Promise.allSettled([...finalizing]);
}

// ---------- calls of a worker that stopped ----------

/** How often a worker renews `updated_at` in the calls it has answered. */
const RENEWAL_MS = 30_000;
/** An answered call that misses this many renewals in a row has no worker. */
const RENEWALS_MISSED = 4;
const DATABASE_DEADLINE_MS = 15_000;

/** Shows that the calls of this worker are alive. Without calls it still writes, to no row: throws when the database takes no writes. */
async function renewAnsweredCalls() {
  const ids = [...activeAudioSocketCalls.values()].map((call) => call.callRowId);
  const { error } = await supabaseAdmin
    .from("voice_calls")
    .update({ status: "connected" })
    .in("id", ids)
    .eq("status", "connected");
  if (error) throw error;
}

/**
 * Closes the calls left `connected` by a worker that stopped in the middle of them: the line fell with
 * it, and nothing else closes them. Nothing in the row says whose it was, and another worker may have
 * calls of its own on the same database, so the renewal decides: only what nobody renews while this
 * looks is closed. No clock is compared. `ended_at` is the last sign of life.
 */
async function closeAbandonedCalls(): Promise<void> {
  const answered = async () => {
    const { data, error } = await supabaseAdmin
      .from("voice_calls")
      .select("id, organization_id, updated_at")
      .eq("provider", "sip")
      .eq("handled_by", "ai")
      .eq("status", "connected");
    if (error) throw error;
    return data;
  };
  let found: Awaited<ReturnType<typeof answered>> = [];
  await untilWritten("left by a stopped worker", async () => {
    found = await answered();
  });
  if (found.length === 0) return;
  try {
    for (let missed = 0; missed < RENEWALS_MISSED; missed++) {
      await new Promise((resolve) => setTimeout(resolve, RENEWAL_MS));
      // Only to know that the database takes writes: while it does not, a missed renewal says nothing.
      await withDeadline(renewAnsweredCalls(), DATABASE_DEADLINE_MS);
    }
    for (const call of found) await withDeadline(closeAbandonedCall(call), DATABASE_DEADLINE_MS);
  } catch (err) {
    // Every call gets the whole time again.
    console.error(`[voice-agent] calls left by a stopped worker not closed, trying again: ${errorSummary(err)}`);
    return closeAbandonedCalls();
  }
}

/** Does nothing when the row moved since it was read: renewed, or ended by its own worker. */
async function closeAbandonedCall(call: { id: string; organization_id: string; updated_at: string }) {
  const { data, error } = await supabaseAdmin
    .from("voice_calls")
    .update({ status: "ended", end_reason: "failed", ended_at: call.updated_at })
    .eq("id", call.id)
    .eq("organization_id", call.organization_id)
    .eq("updated_at", call.updated_at)
    .select("id");
  if (error) throw error;
  if (data.length > 0) console.info(`[voice-agent] call=${call.id} closed: its worker stopped in the middle of it`);
}

// ---------- bootstrap ----------

function assertEnv() {
  // Com endereço próprio para a voz, a chave é a dele (VOICE_REALTIME_API_KEY).
  // `destinoProprio` lança aqui, no boot, se a configuração não serve.
  const required = ["ARI_URL", "ARI_WS_URL", "ARI_USERNAME", "ARI_PASSWORD"];
  if (!destinoProprio()) required.push("OPENAI_API_KEY");
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    throw new Error(`[voice-agent] env faltando: ${missing.join(", ")}`);
  }
}

/**
 * Chamada de SAÍDA nunca passa pela Stasis (ver cabeçalho do arquivo) -- por
 * isso nenhum outro handler fecha o ciclo de vida dela. Sem isto, uma
 * ligação que toca e não é atendida (ou cai antes do AudioSocket conectar)
 * fica com status "ringing" pra sempre na tela, mesmo com o canal já tendo
 * sumido do Asterisk há muito tempo -- foi visto ao vivo assim.
 *
 * A RECEBIDA precisa do mesmo fechamento: ela só sai da Stasis de passagem, e
 * se o AudioSocket nunca conecta, nada mais a encerra. A linha dela não guarda
 * o channel.id nativo, e sim o UUID derivado dele -- por isso a busca é pelos
 * dois (idsDaLinhaDoCanal). Procurar só pelo channel.id deixava toda recebida
 * que caía antes da IA "tocando" para sempre (medido em 2026-11-04).
 *
 * Só mexe em linha ainda "ringing": se o AudioSocket já rodou,
 * finalizeAudioSocketCall() já marcou "ended" e este handler não deve
 * sobrescrever isso (ChannelDestroyed chega DEPOIS, no fim normal da
 * ligação, não é exclusivo de "nunca atendida").
 */
export async function handleChannelDestroyed(event: AriEvent) {
  const channelId = event.channel?.id;
  if (!channelId) return;
  // The caller gave up before the line got here: the mark does not wait for another call.
  unregisteredLines.delete(uuidDoAudioSocketDeEntrada(channelId));
  const incoming = registering.get(uuidDoAudioSocketDeEntrada(channelId));
  if (incoming) incoming.hungUp = true;
  await closeUnanswered(channelId, event.cause_txt);
}

/** Closes the call of a channel that is gone, if it was still ringing. Repeated until the database answers. */
function closeUnanswered(channelId: string, cause?: string): Promise<void> {
  return untilWritten(channelId, () => encerrarSemResposta(channelId, cause));
}

async function encerrarSemResposta(channelId: string, cause?: string) {
  // As colunas vêm no `select` do UPDATE porque é este o único ponto que sabe
  // que a recebida morreu TOCANDO: quem publica o `voice_call.missed` precisa do
  // contato, do telefone e da organização, e uma segunda leitura abriria a
  // janela para a linha mudar entre o fechamento e o evento.
  const { data, error } = await supabaseAdmin
    .from("voice_calls")
    .update({ status: "ended", end_reason: "timeout", ended_at: new Date().toISOString(), answered_at: null })
    .in("asterisk_channel_id", idsDaLinhaDoCanal(channelId))
    .eq("status", "ringing")
    .select("id, organization_id, direction, contact_id, peer_phone")
    .maybeSingle();

  if (error) throw error;
  if (!data) return;

  console.info(
    `[voice-agent] chamada ${data.id} marcada sem resposta (${cause ?? "motivo desconhecido"})`,
  );

  // SÓ A RECEBIDA É "PERDIDA" (#4365): quem ligou e não foi atendido é quem
  // precisa de resposta. Uma ligação FEITA daqui que tocou e caiu não gera
  // evento — quem discou já sabe, e disparar automação nela mandaria mensagem
  // para um contato que nunca ligou.
  //
  // O filtro `status = 'ringing'` acima também é a idempotência: esta linha só
  // casa uma vez, então o evento nasce uma vez por ligação. Atendida
  // (`connected`) e recusada pela tela (`ended`) não casam e não publicam.
  if (data.direction !== "inbound") return;
  await publicarLigacaoPerdida(supabaseAdmin, {
    organizationId: data.organization_id as string,
    callId: data.id as string,
    contactId: (data.contact_id as string | null) ?? null,
    peerPhone: (data.peer_phone as string | null) ?? null,
    endReason: "timeout",
  });
}

export function main() {
  assertEnv();
  console.info("[voice-agent] worker iniciado, conectando ao ARI...");
  const ari = connectAriEvents(async (event) => {
    try {
      if (event.type === "StasisStart") await handleStasisStart(event);
      if (event.type === "ChannelDestroyed") await handleChannelDestroyed(event);
    } catch (err) {
      console.error(`[voice-agent] erro processando evento ARI: ${errorSummary(err)}`);
    }
  });
  const server = startAudioSocketServer();
  // A renewal that fails is made up for by the next one.
  const renewal = setInterval(() => void renewAnsweredCalls().catch(() => undefined), RENEWAL_MS);
  void closeAbandonedCalls();

  let stopping = false;
  const stop = async (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    console.info(`[voice-agent] ${signal}: closing ${activeAudioSocketCalls.size} call(s) in progress`);
    clearInterval(renewal);
    ari.close();
    server.close();
    for (const socket of unidentifiedLines) socket.destroy();
    let code = 0;
    try {
      await withDeadline(
        Promise.all([closeActiveCalls(), Promise.allSettled([...answering]).then(closeActiveCalls)]),
        SHUTDOWN_DEADLINE_MS,
      );
    } catch (err) {
      console.error(`[voice-agent] stopped before every call was written: ${errorSummary(err)}`);
      code = 1;
    }
    process.exit(code);
  };
  process.once("SIGTERM", (signal) => void stop(signal));
  process.once("SIGINT", (signal) => void stop(signal));
}

// O teste do fio importa `handleStasisStart` deste módulo: sem esta guarda,
// importar já ligava o worker (TCP + ARI + assertEnv) dentro do vitest.
// Produção não define nenhuma das três — comportamento idêntico ao de hoje.
if (!process.env.VITEST && !process.env.VITEST_WORKER_ID && process.env.NODE_ENV !== "test") {
  main();
}
