import { env } from "@/lib/env";

const PADRAO_HORAS = 72;

/**
 * How long a data subject's export link lives (OUT-02). One source for the
 * e-mail, the link signed for the operator and the text on the screen.
 */
export function horasDaLigacaoDoExport(): number {
  const raw = process.env.LGPD_EXPORT_EXPIRES_HOURS ?? env.LGPD_EXPORT_EXPIRES_HOURS;
  const n = Number.parseInt(String(raw ?? PADRAO_HORAS), 10);
  return Number.isFinite(n) && n > 0 ? n : PADRAO_HORAS;
}
