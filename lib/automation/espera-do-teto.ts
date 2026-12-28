/** Why an event waits when the number used its daily cap (not the sending window). */
export const ESPERA_DO_TETO = {
  reason: "daily_limit",
  explicacao: "O limite diário de envios deste número já foi atingido.",
} as const;
