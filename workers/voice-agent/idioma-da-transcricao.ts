/**
 * O IDIOMA EM QUE O WHISPER TRANSCREVE A LIGAÇÃO (#6030).
 *
 * A sessão realtime sempre fixou `language: "pt"` — e fixar é certo: sem
 * `language`, o Whisper detecta o idioma a cada trecho e troca no meio da
 * ligação (ruído de linha, palavra ambígua). O que estava errado era o VALOR:
 * numa organização em espanhol ou inglês a fala do cliente era transcrita
 * como se fosse português.
 *
 * A régua é `organizations.locale`. O Whisper não recebe a tag regional
 * (`es-AR`), e sim o código ISO-639-1 (`es`): a variante é da TELA (data,
 * número), não do modelo. Por isso a decisão é pela subtag primária.
 *
 * It does not go through `normalizarIdioma`: that one answers with the default of the product, which is
 * English in an installation and Portuguese under test. It does not know `pt` either, so a Portuguese
 * company was transcribed as English, and no test saw it. A language that is not known is left out.
 *
 * Pura de propósito: quem lê o banco é o worker (`index.ts`). Aqui entra
 * string (ou nada) e sai um dos códigos que o agente de voz atende hoje.
 */
import { modeloEmVigor } from "@/lib/ai/modelos-com-fim";

/** Os idiomas que o produto serve na voz — e que o Whisper recebe por extenso. */
const CODIGOS_DO_WHISPER: ReadonlySet<string> = new Set(["pt", "es", "en", "fr", "tr", "zh", "uk", "nl"]);

/**
 * `organizations.locale` → o código que o Whisper espera (`language`).
 *
 * `pt-BR`/`pt-PT`/`pt` → `"pt"`; `es-AR`/`es-419`/`es` → `"es"`;
 * `en-US`/`en` → `"en"`; `fr-CA`/`fr` → `"fr"`; `tr` → `"tr"`; `zh-CN` → `"zh"`; `uk` → `"uk"`;
 * nulo, vazio ou desconhecido (`de-DE`) → `null`: the service detects it.
 */
export function idiomaDaTranscricao(locale: string | null | undefined): string | null {
  // `-` e `_` são as duas formas de escrever a mesma tag (`es_AR` aparece em
  // integração que monta a string à mão); a primária é o que o modelo entende.
  const primaria = (locale ?? "").trim().toLowerCase().split(/[-_]/)[0] ?? "";
  return CODIGOS_DO_WHISPER.has(primaria) ? primaria : null;
}

/**
 * `session.audio.input.transcription`. OpenAI keeps `whisper-1` while it serves it: the
 * documentation contradicts itself about `gpt-transcribe` inside a realtime session, so the
 * replacement (which takes a list) only comes on the shutdown date. A service of the
 * installation's own keeps what it had.
 */
export function transcricaoDaChamada(
  locale: string | null | undefined,
  servicoProprio: boolean,
  agora: Date = new Date(),
) {
  const idioma = idiomaDaTranscricao(locale);
  const model = servicoProprio ? "whisper-1" : modeloEmVigor("whisper-1", agora);
  if (idioma === null) return { model };
  return model === "whisper-1" ? { model, language: idioma } : { model, languages: [idioma] };
}
