import { phoneLookupVariants } from "@/lib/channels/phone-variants";

/**
 * What a person wrote in a raw webhook delivery that never became a message. `webhook_events_log` is the only place
 * that has it, and the same body can carry other people: only what is addressed by the person's own number is read.
 */
type Objeto = Record<string, unknown>;
const objeto = (v: unknown): Objeto | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Objeto) : null);
const digitos = (v: string) => v.replace(/\D/g, "");

/** Null when the person has no number to look for. A number is compared whole, never inside a longer one or a text. */
export function reconhecerTitular(
  telefones: readonly (string | null | undefined)[],
  lids: readonly (string | null | undefined)[],
): ((endereco: unknown) => boolean) | null {
  const numeros = new Set(
    [...telefones.flatMap((t) => (t ? phoneLookupVariants(t) : [])), ...lids].map((n) => digitos(n ?? "")).filter((n) => n.length >= 8),
  );
  if (numeros.size === 0) return null;
  return (endereco) => typeof endereco === "string" && numeros.has(digitos(endereco.split("@")[0] ?? ""));
}

const textosDe = (o: Objeto): string[] => {
  const interativa = objeto(o.interactive);
  const escolha = objeto(interativa?.button_reply ?? interativa?.list_reply);
  return [o, o.text, o.image, o.video, o.document, o.button]
    .map(objeto)
    .flatMap((x) => (x ? [x.body, x.Body, x.text, x.content, x.caption, x.conversation] : []))
    .concat(escolha?.title)
    .filter((t): t is string => typeof t === "string" && t !== "");
};

/** The texts of the person in the delivery; empty when it is only about them (a receipt); null when it is not theirs. */
export function lerEntrega(no: unknown, ehTitular: (endereco: unknown) => boolean): string[] | null {
  const o = objeto(no);
  if (o) {
    const chave = objeto(o.key) ?? objeto(objeto(o._data)?.key);
    // In a group `from` is the group, and whoever wrote comes in one of the others.
    const autor = o.participant ?? o.author ?? chave?.participantAlt ?? chave?.remoteJidAlt ?? o.from ?? o.wa_id
      ?? objeto(o.sender)?.phoneNumber ?? o.From;
    if (ehTitular(autor) || ehTitular(chave?.participantAlt)) return textosDe(o);
    if (ehTitular(o.recipient_id) || (typeof o.MessageStatus === "string" && ehTitular(o.To))) return [];
    // Her number may be the company's own line: what arrives there is from others, only what leaves it to her is hers.
    if (ehTitular(o.to) && (o.fromMe === true || chave?.fromMe === true)) return textosDe(o);
    // Somebody else's message: a quote or a mention of the person inside it is not hers to receive.
    if (typeof autor === "string") return null;
  }
  const partes = (Array.isArray(no) ? no : Object.values(o ?? {})).map((v) => lerEntrega(v, ehTitular)).filter((p) => p !== null);
  return partes.length > 0 ? partes.flat() : null;
}
