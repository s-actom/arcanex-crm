/**
 * `messages.metadata.remetente_comprovado`: the sender's phone, stored on inbound
 * messages only when the channel itself proves it (signed delivery, number taken
 * from the event). The server writes it; values from outside are never copied.
 */
export const CHAVE_DO_REMETENTE_COMPROVADO = "remetente_comprovado";

const E164 = /^\+[1-9]\d{7,14}$/;

/** Metadata fragment to spread into an inbound row; `{}` whenever there is doubt. */
export function marcaDoRemetenteComprovado(
  telefone: string | null | undefined,
  entregaAssinada: boolean,
): { remetente_comprovado?: string } {
  return entregaAssinada && telefone && E164.test(telefone)
    ? { [CHAVE_DO_REMETENTE_COMPROVADO]: telefone }
    : {};
}

export function lerRemetenteComprovado(metadata: unknown): string | null {
  const valor = (metadata as Record<string, unknown> | null | undefined)?.[CHAVE_DO_REMETENTE_COMPROVADO];
  return typeof valor === "string" && E164.test(valor) ? valor : null;
}

/**
 * `messages.metadata.remetente_lid_comprovado`: the sender's WhatsApp LID (digits
 * only) from a signed delivery. A LID is not a phone: on its own it identifies
 * nobody. It is read beside `remetente_comprovado` of the same delivery, to check
 * the reply address and whether that pair was ever seen tied differently.
 */
export const CHAVE_DO_LID_COMPROVADO = "remetente_lid_comprovado";

const LID = /^\d{5,40}$/;

export function marcaDoLidComprovado(
  lid: string | null | undefined,
  entregaAssinada: boolean,
): { remetente_lid_comprovado?: string } {
  return entregaAssinada && lid && LID.test(lid) ? { [CHAVE_DO_LID_COMPROVADO]: lid } : {};
}

export function lerLidComprovado(metadata: unknown): string | null {
  const valor = (metadata as Record<string, unknown> | null | undefined)?.[CHAVE_DO_LID_COMPROVADO];
  return typeof valor === "string" && LID.test(valor) ? valor : null;
}
