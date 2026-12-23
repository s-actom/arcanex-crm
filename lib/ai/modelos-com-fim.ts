/**
 * Voice models the provider has announced it will switch off, and its official replacement.
 * From the shutdown date on the replacement is used in place of the dead name, at the moment of the
 * call, on the official provider only; what the operator saved is never rewritten.
 * Source: https://developers.openai.com/api/docs/deprecations (read 2026-12-23).
 */
const FIM: ReadonlyArray<[modelo: RegExp, fim: string, substituto: string]> = [
  [/^whisper-1$/, "2027-02-26", "gpt-transcribe"],
  [/^gpt-4o(-mini)?-transcribe(-diarize|-\d{4}-\d{2}-\d{2})?$/, "2027-02-26", "gpt-transcribe"],
  [/^gpt-realtime(-\d{4}-\d{2}-\d{2})?$/, "2027-01-20", "gpt-realtime-2.1"],
  [/^gpt-realtime-mini-2025-10-06$/, "2026-07-23", "gpt-realtime-2.1-mini"],
  [/^gpt-realtime-mini(-\d{4}-\d{2}-\d{2})?$/, "2027-01-20", "gpt-realtime-2.1-mini"],
  [/^gpt-4o-realtime-preview/, "2026-05-07", "gpt-realtime-1.5"],
  // The official replacement of this one (gpt-realtime-mini) ends too, so it goes one step further.
  [/^gpt-4o-mini-realtime-preview/, "2026-05-07", "gpt-realtime-2.1-mini"],
  [/^gpt-4o-mini-realtime(-\d{4}-\d{2}-\d{2})?$/, "2027-01-20", "gpt-realtime-2.1-mini"],
];

const achar = (modelo: string) => FIM.find(([re]) => re.test(modelo));

/** The announced shutdown date (ISO), or `null` when none is known. */
export function fimAnunciado(modelo: string): string | null {
  return achar(modelo)?.[1] ?? null;
}

export function substitutoDoModelo(modelo: string): string | null {
  return achar(modelo)?.[2] ?? null;
}

/** The model to ask the official provider for today (UTC date). */
export function modeloEmVigor(modelo: string, agora: Date = new Date()): string {
  const fim = achar(modelo);
  return fim && agora.toISOString().slice(0, 10) >= fim[1] ? fim[2] : modelo;
}
