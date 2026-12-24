/**
 * Para ONDE a ponte abre a sessão de voz em tempo real.
 *
 * O padrão é a OpenAI, com a chave do agente e o modelo escolhido na aba Voz.
 * Quem instala pode apontar para outro serviço que fale a mesma Realtime API
 * (por exemplo, um recurso próprio no Azure OpenAI) com `VOICE_REALTIME_BASE_URL`
 * e `VOICE_REALTIME_API_KEY`, no mesmo desenho de `TRANSCRIPTION_*`.
 *
 * A chave da OpenAI (da organização ou do `.env`) NUNCA vai para o endereço
 * próprio: por isso a chave dele é obrigatória, sem queda para a outra.
 */
import { modeloEmVigor } from "@/lib/ai/modelos-com-fim";
import { logger } from "@/lib/logger";

export const REALTIME_DA_OPENAI = "https://api.openai.com/v1";

export interface DestinoProprio {
  baseUrl: URL;
  apiKey: string;
  /** Vazio = o modelo escolhido no agente. No Azure, é o nome do deployment. */
  modelo: string;
  /** `VOICE_REALTIME_HIDES_INSTRUCTIONS`: this service leaves the instructions out of `session.updated`. */
  hidesInstructions?: boolean;
}

export interface SessaoDeVoz {
  url: string;
  headers: Record<string, string>;
  modelo: string;
}

type Ambiente = Record<string, string | undefined>;

/**
 * O endereço próprio desta instalação, ou `null` para a OpenAI. LANÇA quando a
 * configuração não serve: quem chama no boot para ali, com o motivo no log, em
 * vez de derrubar uma ligação por vez.
 */
export function destinoProprio(env: Ambiente = process.env): DestinoProprio | null {
  const endereco = env.VOICE_REALTIME_BASE_URL?.trim() ?? "";
  // OpenAI shows the instructions. The option is only for a service that does not, and a word that is
  // not understood stops here instead of making every call fail.
  const hides = env.VOICE_REALTIME_HIDES_INSTRUCTIONS?.trim().toLowerCase() || "false";
  if (hides !== "true" && hides !== "false") {
    throw new Error('VOICE_REALTIME_HIDES_INSTRUCTIONS aceita só "true" ou "false"');
  }
  if (endereco === "") {
    // Chave ou modelo sem endereço era ignorado em silêncio, e o áudio das
    // ligações seguia para a OpenAI com a chave de sempre: quem escolheu outro
    // serviço não percebia.
    if (env.VOICE_REALTIME_API_KEY?.trim() || env.VOICE_REALTIME_MODEL?.trim() || hides === "true") {
      throw new Error(
        "VOICE_REALTIME_API_KEY, VOICE_REALTIME_MODEL e VOICE_REALTIME_HIDES_INSTRUCTIONS exigem VOICE_REALTIME_BASE_URL",
      );
    }
    return null;
  }

  let baseUrl: URL;
  try {
    baseUrl = new URL(endereco);
  } catch {
    throw new Error("VOICE_REALTIME_BASE_URL não é um endereço válido");
  }
  if (baseUrl.protocol !== "https:") throw new Error("VOICE_REALTIME_BASE_URL precisa começar com https://");
  if (baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
    throw new Error("VOICE_REALTIME_BASE_URL aceita só o endereço, sem usuário, senha nem parâmetros");
  }

  const apiKey = env.VOICE_REALTIME_API_KEY?.trim() ?? "";
  if (apiKey === "") throw new Error("VOICE_REALTIME_BASE_URL exige VOICE_REALTIME_API_KEY");

  return { baseUrl, apiKey, modelo: env.VOICE_REALTIME_MODEL?.trim() ?? "", hidesInstructions: hides === "true" };
}

/** O Azure recebe a chave do recurso em `api-key`; `Authorization` lá é para token do Entra. */
function ehAzure(host: string): boolean {
  return host.endsWith(".azure.com");
}

export function sessaoDeVoz(
  agente: { modelo: string; apiKey: string },
  proprio: DestinoProprio | null = destinoProprio(),
): SessaoDeVoz {
  // A service of the operator's own is left as configured; on OpenAI a model that has been
  // switched off is replaced for this call, so the line is still answered.
  const modelo = proprio ? proprio.modelo || agente.modelo : modeloEmVigor(agente.modelo);
  if (!proprio && modelo !== agente.modelo) {
    logger.warn("voice model was shut down by the provider, using its replacement", {
      configured: agente.modelo,
      used: modelo,
    });
  }
  const base = proprio?.baseUrl ?? new URL(REALTIME_DA_OPENAI);
  const url = new URL(base);
  url.protocol = "wss:";
  url.pathname = `${base.pathname.replace(/\/+$/, "")}/realtime`;
  url.searchParams.set("model", modelo);

  const apiKey = proprio?.apiKey ?? agente.apiKey;
  return {
    url: url.toString(),
    headers: ehAzure(base.hostname) ? { "api-key": apiKey } : { Authorization: `Bearer ${apiKey}` },
    modelo,
  };
}
