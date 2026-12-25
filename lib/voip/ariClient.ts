/**
 * workers/voice-agent/ariClient.ts
 *
 * Cliente fino para a Asterisk REST Interface (ARI).
 * Duas superfícies:
 *  - REST: originar chamada, answer, hangup, setar variável, devolver canal
 *    pro dialplan (continueDialplan) — mídia em si vai por AudioSocket (TCP),
 *    não por aqui.
 *  - WebSocket: eventos Stasis (StasisStart, ChannelHangupRequest, etc.)
 *
 * Env esperadas:
 *  ARI_URL           ex: http://asterisk:8088
 *  ARI_WS_URL        ex: ws://asterisk:8088/ari/events
 *  ARI_USERNAME
 *  ARI_PASSWORD
 *  ARI_APP           nome da Stasis app, ex: "voice-agent"
 */

import WebSocket from "ws";

import { errorSummary } from "@/lib/error-summary";
import { NUMERO_DE_DESTINO, normalizarNumeroDeDestino } from "./numero-de-destino";

const ARI_URL = process.env.ARI_URL!;
const ARI_USERNAME = process.env.ARI_USERNAME!;
const ARI_PASSWORD = process.env.ARI_PASSWORD!;
const ARI_APP = process.env.ARI_APP ?? "voice-agent";

/** Deadline of one REST call: a hung PBX must not hold the call being handled. */
const PRAZO_REST_MS = 10_000;

function authHeader() {
  const token = Buffer.from(`${ARI_USERNAME}:${ARI_PASSWORD}`).toString("base64");
  return { Authorization: `Basic ${token}` };
}

async function ariFetch(path: string, init: RequestInit = {}) {
  const res = await fetch(`${ARI_URL}${path}`, {
    signal: AbortSignal.timeout(PRAZO_REST_MS),
    ...init,
    headers: { ...authHeader(), "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw Object.assign(new Error(`ARI ${init.method ?? "GET"} ${path} -> ${res.status}: ${body}`), { status: res.status });
  }
  const ct = res.headers.get("content-type") ?? "";
  return ct.includes("application/json") ? res.json() : null;
}

// ---------- Chamadas de saída (originate) ----------

export interface OriginateParams {
  toNumber: string;        // número de destino, ex: "5551999998888"
  fromNumber?: string;     // caller ID opcional
  trunkEndpoint: string;   // ex: "PJSIP/meu-trunk" (tech/nome-do-endpoint)
  callerLabel?: string;    // vira variable no dialplan, útil pra correlacionar com crm_calls
  /**
   * ID que o PRÓPRIO chamador escolhe pro canal (ARI aceita `channelId` no
   * create). Existe pra fechar uma race real: sem isto, `crm_calls.
   * asterisk_channel_id` só é gravado DEPOIS que o POST retorna — e o
   * StasisStart no worker (processo separado, via WebSocket) pode chegar
   * ANTES dessa segunda escrita, e o worker não acha a linha (visto ao vivo
   * num teste: "número s não mapeado", porque caiu no fallback de inbound).
   * Gerando o id ANTES e gravando na mesma INSERT que cria `crm_calls`,
   * elimina o gap — não tem update() separado esperando o retorno do ARI.
   */
  channelId: string;
}

/**
 * Origina uma chamada de saída e entrega direto pro dialplan (contexto
 * [voice-agent-out] em extensions.conf), NÃO pra Stasis app.
 *
 * Isto NÃO é o padrão ARI usual (a maioria dos exemplos manda pra Stasis) —
 * é assim de propósito: testado ao vivo que uma bridge ARI "mixing" com um
 * canal externalMedia nunca relay o áudio injetado de volta pro trunk (só
 * silêncio, confirmado por captura de payload em várias tentativas). O
 * dialplan chama AudioSocket(${AUDIOSOCKET_UUID}, voice-agent:9092) — TCP
 * puro, sem bridge nenhuma no meio, e o Asterisk cuida da transcodificação
 * pra PCM16 sozinho. `channelId` é reusado como o UUID do AudioSocket (é
 * uma string UUID válida de qualquer forma, gerada em route.ts) — assim o
 * worker sabe qual crm_calls essa conexão TCP corresponde assim que o
 * primeiro frame (tipo UUID) chega, sem StasisStart, sem race.
 */
export async function originateCall(params: OriginateParams) {
  const numero = normalizarNumeroDeDestino(params.toNumber);
  if (!NUMERO_DE_DESTINO.test(numero)) {
    throw new Error('Número de destino inválido: use só dígitos, com "+" opcional no começo (8 a 15 dígitos).');
  }

  // PJSIP rejeita "+" no dial string ("Could not create dialog to invalid
  // URI") — E.164 com "+" é o formato de armazenamento/exibição (crm_calls,
  // phone_numbers), não o que vai na URI SIP. Provedores variam bastante
  // aqui (alguns querem prefixo "00", outros nada); "+" cru nunca funciona.
  const dialNumber = numero.replace(/^\+/, "");

  // Formato PJSIP/<endpoint>/<uri> falha com "Could not create dialog to
  // invalid URI" pra número cru (testado ao vivo, os dois com e sem "+").
  // PJSIP/<destino>@<nome-do-endpoint> é o que este trunk aceita — Asterisk
  // resolve o host/porta pelo AOR do endpoint, não pelo que vem depois do "/".
  // O tronco salvo pela tela (`org-<uuid>-trunk-endpoint`) vem SEM tecnologia —
  // é o nome da seção em `asterisk/pjsip.conf` (migration 0349). Sem o cuidado
  // abaixo, o split deixava tech = nome inteiro e endpointName undefined, e o
  // destino virava `org-.../<número>@undefined` (#6839): o tronco cadastrado
  // e ativo derrubava toda ligação de saída. O env antigo
  // (`VOIP_TRUNK_ENDPOINT=PJSIP/<endpoint>`) continua com o par tech/nome.
  const techENome = params.trunkEndpoint.includes("/")
    ? params.trunkEndpoint.split("/")
    : ["PJSIP", params.trunkEndpoint];
  const [tech, endpointName] = techENome;
  const endpoint = `${tech}/${dialNumber}@${endpointName}`;

  return ariFetch("/ari/channels", {
    method: "POST",
    body: JSON.stringify({
      endpoint,
      context: "voice-agent-out",
      extension: "s",
      priority: 1,
      channelId: params.channelId,
      callerId: params.fromNumber,
      variables: {
        AUDIOSOCKET_UUID: params.channelId,
        ...(params.callerLabel ? { CALL_LABEL: params.callerLabel } : {}),
      },
    }),
  });
}

// ---------- Controle de canal ----------

export async function answerChannel(channelId: string) {
  return ariFetch(`/ari/channels/${channelId}/answer`, { method: "POST" });
}

export async function hangupChannel(channelId: string, reason = "normal") {
  return ariFetch(`/ari/channels/${channelId}?reason=${reason}`, { method: "DELETE" });
}

// ---------- Entrega pro dialplan (AudioSocket, chamadas de ENTRADA) ----------
//
// externalMedia + bridge (RTP/UDP) foram REMOVIDOS daqui — testado ao vivo,
// várias variações (1 canal, 2 canais, portas únicas, marker bit RTP): uma
// bridge ARI "mixing" nunca relay áudio injetado por um canal externalMedia
// de volta pro outro membro, só manda silêncio. Limitação conhecida do
// chan_rtp/externalMedia do Asterisk pra esse padrão de uso — não bug
// nosso, confirmado por pesquisa na comunidade Asterisk. AudioSocket (TCP
// puro, sem bridge no meio) resolve por completo — ver
// workers/voice-agent/audioSocketBridge.ts.

/**
 * Seta uma variável de canal — usado pra passar o UUID do AudioSocket antes
 * de devolver o canal pro dialplan (`continueDialplan`).
 */
export async function setChannelVariable(channelId: string, variable: string, value: string) {
  return ariFetch(`/ari/channels/${channelId}/variable?variable=${encodeURIComponent(variable)}&value=${encodeURIComponent(value)}`, {
    method: "POST",
  });
}

/**
 * Devolve o controle do canal pro dialplan, num contexto/extensão/prioridade
 * específicos — usado pra sair da Stasis app depois que o worker já resolveu
 * a org/agente (chamada de ENTRADA) e seguir pro AudioSocket() no
 * extensions.conf, sem bridge nenhuma no meio.
 */
export async function continueDialplan(channelId: string, context: string, extension: string, priority = 1) {
  return ariFetch(`/ari/channels/${channelId}/continue`, {
    method: "POST",
    body: JSON.stringify({ context, extension, priority }),
  });
}

// ---------- Eventos (WebSocket) ----------

/** Só os campos que o worker de voz lê — o envelope ARI real tem muito mais. */
export interface AriChannel {
  id: string;
  dialplan?: { exten?: string };
  caller?: { number?: string; name?: string };
}

export interface AriEvent {
  type: string;
  channel?: AriChannel;
  /** Só em ChannelDestroyed -- motivo do fim da chamada (texto ITU Q.850). */
  cause_txt?: string;
}

export type AriEventHandler = (event: AriEvent) => void | Promise<void>;

/** Reconnect the event subscription without restarting the AudioSocket server. */
export function connectAriEvents(
  onEvent: AriEventHandler,
  retryTiming: { initialDelayMs: number; maxDelayMs: number; heartbeatMs?: number } = {
    initialDelayMs: 1_000,
    maxDelayMs: 30_000,
  },
): { close(): void } {
  const wsUrl = `${process.env.ARI_WS_URL}?app=${ARI_APP}&api_key=${ARI_USERNAME}:${ARI_PASSWORD}&subscribeAll=true`;
  let socket: WebSocket | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let recoverTimer: ReturnType<typeof setTimeout> | undefined;
  let nextDelayMs = retryTiming.initialDelayMs;
  let stopped = false;
  /** Channels already handed to the handler, so a recovery does not hand them over twice. */
  const announced = new Set<string>();
  /** One per recovery still reading: the calls that ended meanwhile, which its older list may show as waiting. */
  const endedWhileReading = new Set<Set<string>>();
  const heartbeatMs = retryTiming.heartbeatMs ?? 30_000;

  function deliver(event: AriEvent) {
    if (event.type === "StasisStart" && event.channel) {
      // A call that arrives while the waiting ones are being read shows up in both places.
      if (announced.has(event.channel.id)) return;
      announced.add(event.channel.id);
    }
    if (event.type === "ChannelDestroyed" && event.channel) {
      announced.delete(event.channel.id);
      for (const ended of endedWhileReading) ended.add(event.channel.id);
    }
    void onEvent(event);
  }

  // Calls that entered this Stasis app while the events were not arriving, or nobody was running, are still
  // waiting there: only incoming calls sit in it, and handling one moves it out.
  async function recoverWaitingCalls(ws: WebSocket) {
    // Those that ended while disconnected never said so. Calls announced after this point are not in the list.
    const listedBefore = [...announced];
    const ended = new Set<string>();
    endedWhileReading.add(ended);
    try {
      const channels = (await ariFetch("/ari/channels")) as Array<
        AriChannel & { dialplan?: { app_name?: string; app_data?: string } }
      >;
      // Calls that ended after this connection dropped were not reported here: the next connection reads its own list.
      if (stopped || socket !== ws) return;
      const alive = new Set(channels.map((channel) => channel.id));
      for (const id of listedBefore) if (!alive.has(id)) announced.delete(id);
      for (const channel of channels) {
        const waiting =
          channel.dialplan?.app_name === "Stasis" && channel.dialplan.app_data?.split(",")[0] === ARI_APP;
        if (waiting && !announced.has(channel.id) && !ended.has(channel.id)) deliver({ type: "StasisStart", channel });
      }
    } catch (err) {
      console.error(`[ari] chamadas em espera não recuperadas: ${errorSummary(err)}`);
      if (!stopped && socket === ws)
        recoverTimer = setTimeout(() => void recoverWaitingCalls(ws), retryTiming.maxDelayMs);
    } finally {
      endedWhileReading.delete(ended);
    }
  }

  function connect() {
    if (stopped) return;
    retryTimer = undefined;
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl, { handshakeTimeout: PRAZO_REST_MS });
    } catch (err) {
      // The original quotes the whole address, password included, and nobody catches this one: it is printed.
      throw new Error(`ARI_WS_URL does not open: ${errorSummary(err)}`);
    }
    socket = ws;
    // An open socket that stopped answering emits nothing: ping it, and drop it
    // when the previous ping got no answer, so that `close` reconnects.
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let answered = true;

    ws.on("open", () => {
      nextDelayMs = retryTiming.initialDelayMs;
      console.info("[ari] websocket conectado");
      heartbeat = setInterval(() => {
        if (!answered) return ws.terminate();
        answered = false;
        ws.ping();
      }, heartbeatMs);
      void recoverWaitingCalls(ws);
    });
    ws.on("pong", () => {
      answered = true;
    });

    ws.on("message", (raw) => {
      try {
        deliver(JSON.parse(raw.toString()));
      } catch (err) {
        console.error(`[ari] evento inválido: ${errorSummary(err)}`);
      }
    });

    ws.on("error", (err) => console.error(`[ari] erro de websocket: ${errorSummary(err)}`));
    // ws emits close after a connection error too. Scheduling only on close
    // prevents a failed attempt from starting two parallel subscriptions.
    ws.on("close", () => {
      clearInterval(heartbeat);
      clearTimeout(recoverTimer);
      socket = undefined;
      if (stopped) return;
      console.warn("[ari] websocket fechado — nova tentativa em ms:", nextDelayMs);
      retryTimer = setTimeout(connect, nextDelayMs);
      nextDelayMs = Math.min(nextDelayMs * 2, retryTiming.maxDelayMs);
    });
  }

  connect();
  return {
    close() {
      stopped = true;
      clearTimeout(retryTimer);
      clearTimeout(recoverTimer);
      socket?.close();
    },
  };
}
