/**
 * What happens when a call cannot go on with the company's instructions: the customer hears a
 * notice before the line drops, and the team gets a handover item to call back.
 *
 * The notice cannot depend on the provider that has just failed. In order:
 * 1. a recorded phrase, `failure-phrases/<language>.ulaw` (G.711 μ-law, 8 kHz, mono). The repository
 *    ships none yet: dropping the files there is all it takes;
 * 2. the phrase spoken by ElevenLabs, when the organization already has that key and a voice;
 * 3. the "special information tone" of the telephone network (ITU-T E.180), made here.
 * OpenAI's own speech endpoint is left out: it is the same provider, and it shuts down on 2027-01-06.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { registrarChamadaDeIa } from "@/lib/ai/usage/registrar-chamada";
import { sintetizarVoz } from "@/lib/ai/voz/sintetizar";
import { custoDeVozCents } from "@/lib/agent-engine/edge/llm/pricing";
import { byteaToBuffer, decryptKey } from "@/lib/crypto/aes_gcm";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import type { createAdminClient } from "@/lib/supabase/admin";
import { ulawToPcm16 } from "@/lib/voip/ulaw";
import { errorSummary } from "@/lib/voip/error-summary";

type Admin = ReturnType<typeof createAdminClient>;

export interface VoiceFailure {
  /** `server`: something of ours failed before there was a session, in practice the database. */
  cause: "refused" | "unconfirmed" | "instructions_not_shown" | "connection" | "no_instructions" | "no_agent" | "server";
  /** HTTP status of a refused connection. */
  status?: number;
}

const SAMPLE_RATE = 8_000;
const TONE_HZ = [950, 1_400, 1_800];
const TONE_MS = 330;
const TONE_AMPLITUDE = 6_000;
const GAP_MS = 400;
/** Bounds what a broken file or provider could make the customer listen to. */
const LONGEST_NOTICE_MS = 15_000;
const SPEECH_TIMEOUT_MS = 2_500;
/** How long the customer waits for the phrase before the tones take its place. */
const NOTICE_WAIT_MS = 3_000;
const FIRST_RETRY_MS = 2_000;
const LONGEST_RETRY_MS = 60_000;
const ATTEMPT_DEADLINE_MS = 15_000;
const GIVE_UP_AFTER_MS = 24 * 3_600_000;
const DEFAULT_SPEECH_MODEL = "eleven_multilingual_v2";
const WAV_HEADER_BYTES = 44;

const bytesFor = (ms: number) => Math.round((SAMPLE_RATE * ms) / 1000) * 2;

/** Three rising tones, twice: known on any telephone network as "the call cannot be completed". */
export function failureTone(): Buffer {
  const tones = TONE_HZ.map((hz) => {
    const pcm = Buffer.alloc(bytesFor(TONE_MS));
    for (let i = 0; i * 2 < pcm.length; i += 1) {
      pcm.writeInt16LE(Math.round(TONE_AMPLITUDE * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE)), i * 2);
    }
    return pcm;
  });
  const gap = Buffer.alloc(bytesFor(GAP_MS));
  return Buffer.concat([...tones, gap, ...tones, gap]);
}

/** Rejects when `work` takes longer than `ms`. What it does after that is ignored. */
export async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`no answer in ${ms} ms`), { code: "ETIMEDOUT" })), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** What the customer hears: the phrase, or the tones when nobody says it in time. Never rejects. */
export async function noticeAudio(speak: () => Promise<Buffer | null>): Promise<Buffer> {
  const phrase = await withDeadline(speak(), NOTICE_WAIT_MS).catch(() => null);
  return phrase && phrase.length > 0 ? phrase : failureTone();
}

/** 24 kHz to 8 kHz, averaging each three samples. */
function toTelephoneRate(pcm: Buffer): Buffer {
  const out = Buffer.alloc(Math.floor(pcm.length / 6) * 2);
  for (let i = 0; i < out.length; i += 2) {
    const at = i * 3;
    out.writeInt16LE(Math.round((pcm.readInt16LE(at) + pcm.readInt16LE(at + 2) + pcm.readInt16LE(at + 4)) / 3), i);
  }
  return out;
}

async function recordedPhrase(language: Idioma): Promise<Buffer | null> {
  try {
    return ulawToPcm16(await readFile(join(process.cwd(), "workers/voice-agent/failure-phrases", `${language}.ulaw`)));
  } catch {
    return null;
  }
}

async function spokenPhrase(admin: Admin, organizationId: string, language: Idioma): Promise<Buffer | null> {
  const [{ data: org }, { data: key }] = await Promise.all([
    admin.from("organizations").select("settings").eq("id", organizationId).maybeSingle(),
    admin
      .from("ai_provider_credentials")
      .select("api_key_encrypted, api_key_iv, api_key_tag")
      .eq("organization_id", organizationId)
      .eq("provider", "elevenlabs")
      .eq("is_active", true)
      .not("validated_at", "is", null)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
  ]);
  const voice = (org?.settings as { voz?: { voice_id?: string; model_id?: string } } | null | undefined)?.voz;
  if (!voice?.voice_id || !key) return null;

  const modelId = voice.model_id ?? DEFAULT_SPEECH_MODEL;
  const startedAt = Date.now();
  const { audio, caracteres } = await sintetizarVoz(
    {
      apiKey: decryptKey({
        ciphertext: byteaToBuffer(key.api_key_encrypted),
        iv: byteaToBuffer(key.api_key_iv),
        tag: byteaToBuffer(key.api_key_tag),
      }),
      voiceId: voice.voice_id,
      modelId,
      texto: traduzir(
        "Desculpe, não foi possível continuar esta ligação. A nossa equipe já foi avisada. Até logo.",
        language,
      ),
      formato: "wav",
    },
    (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS) }),
  );
  void registrarChamadaDeIa(admin, {
    organization_id: organizationId,
    purpose: "sintese_de_voz",
    provider: "elevenlabs",
    model: modelId,
    input_tokens: 0,
    output_tokens: 0,
    cost_cents: custoDeVozCents(caracteres),
    latency_ms: Date.now() - startedAt,
  });
  return toTelephoneRate(audio.subarray(WAV_HEADER_BYTES));
}

/** One synthesis per organization and language: an outage fails many calls with the same phrase. */
const spokenBefore = new Map<string, Buffer>();

/** PCM16 at 8 kHz with the phrase, or `null` when there is no voice to say it. Never rejects. */
export async function failurePhrase(admin: Admin, organizationId: string, language: Idioma): Promise<Buffer | null> {
  const recorded = await recordedPhrase(language);
  if (recorded) return recorded.subarray(0, bytesFor(LONGEST_NOTICE_MS));
  const cacheKey = `${organizationId}|${language}`;
  const known = spokenBefore.get(cacheKey);
  if (known) return known;
  try {
    const spoken = (await spokenPhrase(admin, organizationId, language))?.subarray(0, bytesFor(LONGEST_NOTICE_MS)) ?? null;
    if (spoken) spokenBefore.set(cacheKey, spoken);
    return spoken;
  } catch (err) {
    console.error("[voice-agent] failure phrase not spoken:", errorSummary(err));
    return null;
  }
}

const CAUSE: Record<VoiceFailure["cause"], string> = {
  refused: "O fornecedor de voz recusou a configuração: confirme o modelo em IA, Agentes, aba Voz",
  unconfirmed: "O fornecedor de voz não confirmou a configuração a tempo",
  instructions_not_shown:
    "O serviço de voz não mostra as instruções que usa, e a ligação não pode seguir sem essa prova. Se confia nesse serviço, falta ligar VOICE_REALTIME_HIDES_INSTRUCTIONS=true na instalação",
  connection: "A conexão com o fornecedor de voz falhou",
  no_instructions: "O agente de voz não tem instruções: escreva-as em IA, Agentes",
  no_agent: "Nenhum agente publicado atende este canal. Publique uma versão do agente em IA › Agentes.",
  server: "O servidor não respondeu como esperado.",
};

export interface FailedCall {
  organizationId: string;
  callId: string;
  contactId: string | null;
}

/**
 * Repeats `write` until the database takes it, for a day: a call that failed because the database
 * stopped can only be handed over when it is back. Never rejects. What is waiting lives in this
 * process, so a restart during the outage loses it; the call itself stays in the call list.
 */
export async function untilWritten(call: string, write: () => Promise<void>): Promise<void> {
  const startedAt = Date.now();
  for (let wait = FIRST_RETRY_MS; ; wait = Math.min(wait * 2, LONGEST_RETRY_MS)) {
    try {
      await withDeadline(write(), ATTEMPT_DEADLINE_MS);
      return;
    } catch (err) {
      const over = Date.now() - startedAt >= GIVE_UP_AFTER_MS;
      if (over || wait === FIRST_RETRY_MS) {
        console.error(
          `[voice-agent] call=${call} handover of the failed call not written, ${over ? "given up" : "trying again"}: ${errorSummary(err)}`,
        );
      }
      if (over) return;
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/**
 * The handover item the team already works from in Central (`kind = 'handoff'`), pointing at the
 * customer. `other` does not accept a contact as its destination, so it had no link to call back.
 */
export async function handOverFailedCall(
  admin: Admin,
  call: FailedCall & { language: Idioma },
  failure: VoiceFailure,
): Promise<void> {
  const cause = traduzir(CAUSE[failure.cause], call.language);
  const { error } = await admin.from("agent_inbox_items").insert({
    // One handover per call: repeating an insert whose answer was lost is a duplicate, not a second item.
    id: call.callId,
    organization_id: call.organizationId,
    kind: "handoff",
    severity: "critical",
    title: traduzir("A IA não conseguiu continuar uma ligação — ligue de volta ao cliente", call.language),
    body: `${traduzir("A ligação terminou antes do fim do atendimento.", call.language)}\n${traduzir("Causa", call.language)}: ${cause}${failure.status ? ` (HTTP ${failure.status})` : ""}`,
    ...(call.contactId ? { ref_kind: "contact", ref_id: call.contactId } : {}),
  });
  if (error && error.code !== "23505") throw error;
}
