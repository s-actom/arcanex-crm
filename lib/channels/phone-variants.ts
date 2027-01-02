/**
 * Nono dígito brasileiro: a mesma pessoa chega com 12 ou 13 dígitos.
 *
 * ─── O problema, medido contra a WABA real em 2026-07-29 ─────────────────────
 *   envio (funcionou)        5531998966398   13 dígitos
 *   `wa_id` do inbound        553198966398   12 dígitos, sem o nono
 *
 * Sem tratar, o contato que recebe e o que responde viram DOIS — conversa
 * partida, histórico fragmentado, e silencioso.
 *
 * ─── O que o CRM guarda e mostra ────────────────────────────────────────────
 * Celular BR é sempre a forma COM o nono (`+5532984793302`). É o que o
 * brasileiro espera ler e copiar. Fixo (local 2–5) e número de outro país
 * ficam como chegaram — inventar um 9 num fixo fundiria duas pessoas.
 *
 * ─── O que o WhatsApp/WAHA aceitam ──────────────────────────────────────────
 * O wa_id registrado pode omitir o 9. A busca usa as DUAS grafias
 * (`phoneLookupVariants`); o envio pergunta ao transporte (`check-exists`)
 * qual delas existe, em `lib/waha/resolve-contact-whatsapp-id.ts`. Não
 * adivinhar o formato de envio a partir do cadastro.
 */

/** Só dígitos, sem `+`. */
function digitsOf(raw: string): string {
  return raw.replace(/\D/g, "");
}

/**
 * Formas pelas quais este número pode estar gravado. A primeira é sempre a original;
 * a segunda (quando existe) é a contraparte com/sem o nono dígito.
 *
 * Devolve E.164 **com `+`**, que é como `contacts.phone_number` guarda.
 */
export function phoneLookupVariants(raw: string): string[] {
  const d = digitsOf(raw);
  if (d.length === 0) return [];

  const original = `+${d}`;
  // Fora do Brasil o nono dígito não existe — variante única, sem inventar regra.
  if (!d.startsWith("55")) return [original];

  const ddd = d.slice(2, 4);
  const local = d.slice(4);
  // DDD brasileiro válido começa em 1 (11..99). Fora disso não arriscamos nada.
  if (ddd.length !== 2 || !/^[1-9][0-9]$/.test(ddd)) return [original];

  // 12 dígitos: 55 + DDD + 8 locais. Celular antigo perdeu o 9 → a variante o devolve.
  // Só quando o local começa em 6-9, que é a faixa de celular; 2-5 é fixo e fica fora.
  if (local.length === 8) {
    if (!/^[6-9]/.test(local)) return [original];
    return [original, `+55${ddd}9${local}`];
  }

  // 13 dígitos: 55 + DDD + 9 locais começando em 9 → a variante remove o nono.
  //
  // A checagem do que SOBRA é o que torna esta direção tão prudente quanto a outra.
  // Sem ela, um `9` grudado num número de fixo (5531 9 3234-5678) geraria a variante
  // 553132345678 — que é o fixo REAL de outra pessoa. Regra generosa na volta desfaz
  // a cautela da ida, e a fusão de dois contatos não tem retorno.
  if (local.length === 9 && local.startsWith("9") && /^[6-9]/.test(local.slice(1))) {
    return [original, `+55${ddd}${local.slice(1)}`];
  }

  return [original];
}

/**
 * Forma canônica de CRM: celular BR sempre COM o nono dígito.
 *
 * Entre as variantes de busca, a mais longa é a que tem o 9. Fixo e estrangeiro
 * só têm uma variante — devolvem o próprio número.
 */
export function canonicalPhoneBR(raw: string): string {
  const variants = phoneLookupVariants(raw);
  if (variants.length === 0) return raw.trim();
  return variants.reduce((a, b) => (digitsOf(a).length >= digitsOf(b).length ? a : b));
}

/** Exibição: mesma regra da gravação. Vazio continua vazio. */
export function phoneForDisplay(raw: string | null | undefined): string {
  if (raw == null || !raw.trim()) return "";
  return canonicalPhoneBR(raw);
}

/**
 * Os dois números são a MESMA pessoa, considerando o nono dígito?
 *
 * Útil para asserção e para decidir merge.
 */
export function samePhone(a: string, b: string): boolean {
  const va = new Set(phoneLookupVariants(a));
  return phoneLookupVariants(b).some((v) => va.has(v));
}

/** O número da lista que é o mesmo telefone de `numero`, considerando o nono dígito. */
export function mesmoTelefoneNaLista(
  numeros: ReadonlyArray<string | null | undefined>,
  numero: string,
): string | undefined {
  return numeros.find((n): n is string => Boolean(n) && samePhone(n as string, numero));
}

/** Normaliza telefone BR para E.164 com o nono dígito no celular. */
export function normalizePhoneBR(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const digits = raw.replace(/\D/g, "");
  let e164: string | null = null;
  if (raw.trim().startsWith("+")) {
    e164 = /^\d{8,15}$/.test(digits) ? `+${digits}` : null;
  } else if (digits.length === 12 || digits.length === 13) {
    e164 = digits.startsWith("55") ? `+${digits}` : null;
  } else if (digits.length === 10 || digits.length === 11) {
    e164 = `+55${digits}`;
  }
  return e164 ? canonicalPhoneBR(e164) : null;
}

/**
 * A number read from an imported spreadsheet, completed with the organization's country.
 * Without a country (or in Brazil) this is `normalizePhoneBR`. A number that already
 * carries its country code is never prefixed again; a national number of a country we
 * have no format for is rejected instead of guessed.
 */
export function normalizePhoneForCountry(raw: unknown, country: string | null | undefined): string | null {
  const code = (country ?? "").trim().toUpperCase();
  if (code === "" || code === "BR") return normalizePhoneBR(raw);
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (text.startsWith("+")) return normalizePhoneBR(text);
  const digits = text.replace(/\D/g, "");
  if (digits.startsWith("00")) return normalizePhoneBR(`+${digits.slice(2)}`);
  if (/^55\d{10,11}$/.test(digits)) return normalizePhoneBR(digits);
  if (code === "PT") {
    if (/^[239]\d{8}$/.test(digits)) return `+351${digits}`;
    if (/^351[239]\d{8}$/.test(digits)) return `+${digits}`;
  }
  return null;
}

/**
 * Normalizes a buyer phone from an order payload to canonical E.164 (`+` and calling code).
 *
 * Unlike `normalizePhoneForCountry`, a missing or unknown country NEVER falls back to Brazil
 * or the organization's country: national numbers are completed only when a reliable country
 * origin (such as the order address country, or Brazil for BR-only stores) is explicitly given.
 */
export function normalizeOrderBuyerPhone(
  raw: unknown,
  reliableCountry: string | null | undefined,
): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text) return null;

  if (text.startsWith("+")) {
    const digits = text.replace(/\D/g, "");
    return /^[1-9]\d{7,14}$/.test(digits) ? canonicalPhoneBR(`+${digits}`) : null;
  }

  const digits = text.replace(/\D/g, "");
  if (text.startsWith("00")) {
    const intl = digits.slice(2);
    return /^[1-9]\d{7,14}$/.test(intl) ? canonicalPhoneBR(`+${intl}`) : null;
  }

  const code = (reliableCountry ?? "").trim().toUpperCase();
  if (!code) return null;

  if (code === "BR") {
    const semZero = /^0([1-9][1-9]\d{8,9})$/.exec(digits)?.[1] ?? digits;
    if (/^55[1-9][0-9]\d{8,9}$/.test(semZero)) return canonicalPhoneBR(`+${semZero}`);
    if (/^[1-9][0-9]\d{8,9}$/.test(semZero)) return canonicalPhoneBR(`+55${semZero}`);
    return null;
  }

  if (code === "PT") {
    if (/^[239]\d{8}$/.test(digits)) return `+351${digits}`;
    if (/^351[239]\d{8}$/.test(digits)) return `+${digits}`;
  }

  return null;
}
