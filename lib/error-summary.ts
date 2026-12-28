/**
 * What may be written of an error. Its text belongs to somebody else: the provider repeats the
 * company's instructions or the customer's words, the database repeats the value it refused, a
 * parser quotes what it read. So the log gets four fields, and only when they look like a code.
 */

/** Seven digits, with or without separators, may be a telephone number. */
const PHONE = /\d(?:[-.]?\d){6}/;

export function codeOnly(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value);
  return /^[\w.[\]-]{1,80}$/.test(text) && !PHONE.test(text) ? text : null;
}

/** Some failures come with words instead of a code: the network under `fetch`, and the opening of a WebSocket. */
const codeInWords = (message: unknown) =>
  String(message).match(/fetch failed|timed out|(?<=^Unexpected server response: )\d{3}$/)?.[0].replace(" ", "_");

export function errorSummary(error: unknown): string {
  const e = (error ?? {}) as Record<string, unknown> & { cause?: { code?: unknown } | null };
  const fields = {
    type: e.type ?? e.name,
    code: e.code || e.cause?.code || e.status || codeInWords(e.message),
    param: e.param,
    event_id: e.event_id,
  };
  const written = Object.entries(fields).flatMap(([name, value]) => (codeOnly(value) ? [`${name}=${value}`] : []));
  return written.join(" ") || "no code";
}
