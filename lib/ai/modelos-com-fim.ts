/**
 * Voice models the provider has announced it will switch off. Used to warn, never to swap what an
 * operator configured. Source: https://developers.openai.com/api/docs/deprecations (read 2026-12-23).
 */
const FIM: ReadonlyArray<[RegExp, string]> = [
  [/^whisper-1$/, "2027-02-26"],
  [/^gpt-4o(-mini)?-transcribe(-diarize|-\d{4}-\d{2}-\d{2})?$/, "2027-02-26"],
  [/^gpt-realtime(-mini)?(-\d{4}-\d{2}-\d{2})?$/, "2027-01-20"],
  [/^gpt-4o(-mini)?-realtime-preview/, "2026-05-07"],
];

/** The announced shutdown date (ISO), or `null` when none is known. */
export function fimAnunciado(modelo: string): string | null {
  return FIM.find(([re]) => re.test(modelo))?.[1] ?? null;
}
