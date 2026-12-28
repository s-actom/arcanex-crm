/**
 * Transcrição de áudio plugável (Onda 3). Default: API speech-to-text
 * OpenAI-compatível (Whisper) via BYOK. O derivado é texto → alimenta QUALQUER
 * modelo de chat (camada universal). Um backend mlx-whisper local implementa a
 * mesma interface para self-host em Apple Silicon (fora deste MVP).
 */
import { fimAnunciado, modeloEmVigor } from "@/lib/ai/modelos-com-fim";
import { duracaoDoAudioEmSegundos } from "@/lib/messaging/media/voice-transcode";
import { logger } from "@/lib/logger";
import { custoDeAudioCents, custoDeAudioPorTokensCents, type TokenUsage } from "@/lib/agent-engine/edge/llm/pricing";
import { semBarraFinal } from "@/lib/sem-barra-final";

export interface TranscriptionProvider {
  transcribe(audio: Buffer, mime: string): Promise<string>;
  /**
   * Medição devolvida pelo fornecedor. O modelo de conversa traz tokens;
   * o serviço OpenRouter pode trazer o custo em USD, convertido para centavos;
   * a OpenAI devolve a duração que ela própria cobra (`usage.seconds` no
   * `whisper-1`), que vezes o preço publicado por minuto é o custo — não é
   * estimativa. Ausência de custo continua null, nunca um preço inventado.
   */
  transcribeMedindo?(audio: Buffer, mime: string): Promise<{
    texto: string;
    uso: TokenUsage | null;
    custoCents?: number | null;
    /** The model actually asked for, when it differs from the configured one. */
    modelo?: string;
  }>;
}

/**
 * Os degraus da escada que chamam `/v1/audio/transcriptions` (abaixo). Esses
 * serviços podem informar o custo da chamada, mas não usam a tabela de preço
 * por tokens do modelo de conversa. Quando o serviço não informa custo, fica
 * null. Esta lista em `origem_da_escolha` separa essa ausência do preço de LLM
 * desconhecido no aviso de orçamento (`lib/ai/budget/check.ts`).
 *
 * `padrao_openrouter` (#3382) é o degrau 3: a própria OpenRouter transcreve
 * com a chave da conversa. `usage.cost`, quando válido, mede USD da chamada;
 * sem esse campo, o custo continua desconhecido.
 *
 * Na OpenAI (degrau 2, e o degrau 1 sem endereço próprio), o `whisper-1` é
 * cobrado por DURAÇÃO: a resposta traz `usage.type='duration'` com `seconds`,
 * e o custo é esse número vezes o preço publicado (`custoDeAudioCents`). Sem o
 * campo, ou em outro endereço que aceite o nome `whisper-1`, continua null.
 *
 * `elevenlabs_escolhido` é o degrau 0: o Scribe que a organização escolheu no
 * painel (`escada-de-transcricao.ts`). Cobrado por minuto pelo ElevenLabs, sem
 * custo informado na resposta — mesmo caso dos serviços acima.
 */
export const ORIGENS_DA_TRANSCRICAO_POR_SERVICO = [
  // #4713: o serviço compatível com OpenAI ESCOLHIDO pela organização. É
  // serviço de transcrição como os outros desta lista — não é modelo de
  // conversa —, então fica fora da conta de token do aviso de orçamento.
  "servico_compativel_da_organizacao",
  "servico_da_instalacao",
  "padrao_openai_compativel",
  "padrao_openrouter",
  "elevenlabs_escolhido",
] as const;

export interface TranscriptionCreds {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  /**
   * Idiomas esperados no áudio (ISO-639-1). Vazio = o serviço detecta sozinho,
   * que é o comportamento de sempre.
   *
   * Existe porque a detecção sozinha ALUCINA em áudio curto, com ruído ou com
   * sotaque regional. Medido numa loja em espanhol (26/09/2026, 14 áudios
   * reais de clientes): `whisper-1` sem idioma devolveu "Thanks for
   * watching!" para um áudio sem fala, uma frase em GREGO para "mejor dejamos
   * ahí nomás" (o cliente cancelando) e "ya es claro" para "ya es caro" — e o
   * agente respondeu ao que leu. Com o idioma declarado, `gpt-transcribe`
   * acertou os três e devolveu vazio para o áudio sem fala.
   */
  languages?: readonly string[];
  /**
   * Cabeçalhos EXTRA da chamada, por cima do `Authorization` (#3382: os de
   * atribuição da OpenRouter, `HTTP-Referer`/`X-Title`, que a própria
   * OpenRouter documenta como opcionais). Nulo/ausente = só o Authorization de
   * sempre; o Authorization NUNCA é sobrescrevível por aqui.
   */
  headers?: Record<string, string> | undefined;
  /** Contrato do fornecedor, sem alterar o teto global de mídia. */
  maxAudioBytes?: number;
  /** Apenas no contrato OpenRouter: usage.cost é o total da chamada em USD. */
  medirCustoEmUsd?: boolean;
}

export class TranscriptionTooLargeError extends Error {
  override readonly name = "transcription_audio_too_large";
  constructor(readonly limitBytes: number) {
    super("transcription_audio_too_large");
  }
}

const DEFAULT_BASE = "https://api.openai.com";
/**
 * The rule of the calls (`transcricaoDaChamada`): OpenAI keeps `whisper-1` until the day it is switched
 * off, then gets the official replacement (`modeloEmVigor`). Not before: `gpt-transcribe` uses the same
 * key and endpoint, but OpenAI's free tier does not serve it, and an update may not stop a transcription
 * that works. A compatible service at another address keeps receiving the name it always got.
 * Source: https://developers.openai.com/api/docs/models/gpt-transcribe (read 2026-12-23).
 */
const DEFAULT_MODEL = "whisper-1";

const naOpenAi = (baseUrl: string | undefined) =>
  ["", DEFAULT_BASE].includes(semBarraFinal((baseUrl ?? "").trim()).replace(/\/v1$/, ""));

/** Shutdown notices already written: the default has one, and a line per voice note would bury the rest. */
const fimAvisado = new Set<string>();

/**
 * O modelo que transcreve de verdade: o de `TRANSCRIPTION_MODEL` quando a
 * instalação o define, senão `whisper-1`; na OpenAI, a partir do dia em que um
 * modelo é desligado, o substituto dele. Uma função só para o worker (que
 * transcreve) e a tela de Provedores (que ANUNCIA o modelo) — duas leituras
 * separadas fariam a tela dizer `whisper-1` com outro modelo em uso.
 *
 * Com `TRANSCRIPTION_BASE_URL` preenchido e sem `TRANSCRIPTION_API_KEY`, o
 * modelo do `.env` foi escrito para OUTRO serviço (o exemplo do `.env.example`
 * é `whisper-large-v3`, do Groq), e a chamada vai à OpenAI com a chave da
 * organização: pedir esse modelo lá quebraria no update uma transcrição que
 * funciona com `whisper-1`. Nesse caso vale `whisper-1`, como antes.
 */
export function modeloDeTranscricaoEmVigor(doAmbiente: {
  model: string | undefined;
  apiKey: string | undefined;
  baseUrl: string | undefined;
}): string {
  const m = (doAmbiente.model ?? "").trim();
  const semChaveDoServico = (doAmbiente.apiKey ?? "").trim() === "";
  const modeloDeOutroServico = (doAmbiente.baseUrl ?? "").trim() !== "" && semChaveDoServico;
  const modelo = m === "" || modeloDeOutroServico ? DEFAULT_MODEL : m;
  return semChaveDoServico || naOpenAi(doAmbiente.baseUrl) ? modeloEmVigor(modelo) : modelo;
}

/**
 * `TRANSCRIPTION_LANGUAGES` ("es" ou "pt,es") → lista de códigos. Tolerante de
 * propósito: é variável opcional de `.env`, e grafia errada não pode derrubar
 * o worker — o código que não tem forma de ISO-639 fica de fora e o resto vale.
 */
export function idiomasDaTranscricao(bruto: string | undefined): string[] {
  return (bruto ?? "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter((x) => /^[a-z]{2,3}$/.test(x));
}

/**
 * Como o idioma vai no corpo, conforme o modelo. Os modelos novos da OpenAI
 * (`gpt-transcribe`, `gpt-live-transcribe`) recebem a LISTA `languages[]`; os
 * anteriores (`whisper-1`, `gpt-4o-*-transcribe`, os Whisper de terceiros)
 * recebem UM `language`. Mandar os dois é recusado pela API.
 */
export function camposDeIdioma(model: string, languages: readonly string[]): [string, string][] {
  if (languages.length === 0) return [];
  return /^gpt-(live-)?transcribe\b/.test(model)
    ? languages.map((l): [string, string] => ["languages[]", l])
    : [["language", languages[0]!]];
}

/** Exportada: `transcription-elevenlabs.ts` precisa do mesmo mapeamento MIME→extensão. */
export function extFor(mime: string): string {
  const base = mime.split(";")[0]!.trim().toLowerCase();
  if (base.includes("ogg")) return "ogg";
  if (base.includes("mpeg") || base.includes("mp3")) return "mp3";
  if (base.includes("mp4") || base.includes("m4a")) return "m4a";
  if (base.includes("webm")) return "webm";
  if (base.includes("wav")) return "wav";
  return "bin";
}

interface UsoDaResposta {
  cost?: unknown;
  type?: unknown;
  seconds?: unknown;
  input_tokens?: unknown;
  output_tokens?: unknown;
  input_token_details?: { audio_tokens?: unknown; text_tokens?: unknown };
}

const contagem = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null);

/**
 * Cost of a call to OpenAI itself, from either `usage` shape: billed seconds, or token counts.
 * A token-shaped answer from a model without published token prices is priced per minute over the
 * measured length of the audio. Whatever cannot be priced is warned about, never silently free.
 */
async function custoNaOpenAi(
  model: string,
  usage: UsoDaResposta | undefined,
  medir: () => Promise<number | null>,
): Promise<{ custoCents: number | null; uso: TokenUsage | null }> {
  let custoCents = custoDeAudioCents(model, usage?.seconds);
  let uso: TokenUsage | null = null;
  const entrada = contagem(usage?.input_tokens);
  const saida = contagem(usage?.output_tokens);
  if (custoCents === null && usage?.type === "tokens" && entrada !== null && saida !== null) {
    uso = { inputTokens: entrada, outputTokens: saida, cacheReadTokens: 0, cacheWriteTokens: 0 };
    // Without the split, all input is audio: the dearer rate, so the budget is not undercounted.
    const texto = contagem(usage.input_token_details?.text_tokens) ?? 0;
    custoCents =
      custoDeAudioPorTokensCents(model, { audio: Math.max(0, entrada - texto), texto, saida }) ??
      custoDeAudioCents(model, await medir());
  }
  if (custoCents === null) {
    logger.warn("transcription cost unknown: not counted in the AI budget", {
      model,
      usage_type: typeof usage?.type === "string" ? usage.type.slice(0, 20) : null,
    });
  }
  return { custoCents, uso };
}

export function apiTranscriptionProvider(
  creds: TranscriptionCreds,
  fetchImpl: typeof fetch = fetch,
  medirDuracao: (audio: Buffer) => Promise<number | null> = duracaoDoAudioEmSegundos,
): TranscriptionProvider {
  const rawBase = semBarraFinal((creds.baseUrl ?? DEFAULT_BASE).trim());
  const base = rawBase.replace(/\/v1$/, "");
  const oficial = naOpenAi(creds.baseUrl);
  const configurado = creds.model ?? DEFAULT_MODEL;
  const transcrever = async (audio: Buffer, mime: string) => {
    if (creds.maxAudioBytes !== undefined && audio.byteLength > creds.maxAudioBytes) {
      throw new TranscriptionTooLargeError(creds.maxAudioBytes);
    }
    // Decided per call: a worker that has been up since before the date must switch too.
    const model = oficial ? modeloEmVigor(configurado) : configurado;
    const fim = oficial ? fimAnunciado(configurado) : null;
    const aviso = `${configurado} ${model}`;
    if (fim && !fimAvisado.has(aviso)) {
      fimAvisado.add(aviso);
      if (model !== configurado) {
        logger.warn("transcription model was shut down by the provider, using its replacement", {
          configured: configurado,
          used: model,
          shutdown: fim,
        });
      } else {
        logger.warn("transcription model has an announced shutdown date", { model, shutdown: fim });
      }
    }
    const form = new FormData();
    form.append("model", model);
    form.append(
      "file",
      new Blob([new Uint8Array(audio)], { type: mime.split(";")[0]!.trim() }),
      `audio.${extFor(mime)}`,
    );
    for (const [campo, valor] of camposDeIdioma(model, creds.languages ?? [])) form.append(campo, valor);
    const res = await fetchImpl(`${base}/v1/audio/transcriptions`, {
      method: "POST",
      headers: { ...creds.headers, Authorization: `Bearer ${creds.apiKey}` },
      body: form,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`transcription_${res.status}`);
    }
    const json = (await res.json()) as { text?: string; usage?: UsoDaResposta };
    // `usage.cost` só no contrato que o declara em USD (OpenRouter): outro servidor
    // compatível poderia devolver `cost` noutra unidade.
    const custoEmUsd = creds.medirCustoEmUsd ? json.usage?.cost : undefined;
    const informado = typeof custoEmUsd === "number" && Number.isFinite(custoEmUsd) && custoEmUsd >= 0
      && Number.isFinite(custoEmUsd * 100) ? custoEmUsd * 100 : null;
    // O preço da OpenAI só vale para pedido que FOI à OpenAI: um servidor
    // compatível (Groq, local) que aceite o nome `whisper-1` cobra outra coisa.
    const medido = base === DEFAULT_BASE && informado === null
      ? await custoNaOpenAi(model, json.usage, () => medirDuracao(audio))
      : { custoCents: null, uso: null };
    return {
      texto: json.text ?? "",
      uso: medido.uso,
      custoCents: informado ?? medido.custoCents,
      ...(model !== configurado ? { modelo: model } : {}),
    };
  };
  return {
    transcribe: async (audio, mime) => (await transcrever(audio, mime)).texto,
    transcribeMedindo: transcrever,
  };
}
