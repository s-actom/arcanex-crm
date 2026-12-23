/**
 * Whether the company records the IP and browser of whoever clicks a Meta ad link
 * (`organizations.settings.conversions.record_click_identity`). Absent is OFF:
 * they are personal data of someone who has not even written yet (TL22/TL36).
 */
export function registoDaIdentidadeDoCliqueLigado(settings: unknown): boolean {
  if (!settings || typeof settings !== "object") return false;
  const conversions = (settings as Record<string, unknown>).conversions;
  if (!conversions || typeof conversions !== "object") return false;
  return (conversions as Record<string, unknown>).record_click_identity === true;
}
