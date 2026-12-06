/**
 * Sentry DSN resolution — telemetry is opt-in and operator-owned.
 *
 * Arcanex CRM never ships a default DSN and never sends data to the
 * maintainers' infrastructure. `SENTRY_DSN` empty (or `off`, `false`, `0`)
 * disables the SDK entirely. A non-empty value must be the operator's own
 * DSN. The legacy community token `comunidade` is rejected so an inherited
 * `.env` cannot silently enable upstream telemetry.
 */

/** Retained for import compatibility; there is no default DSN. */
export const DEFAULT_SENTRY_DSN = "";

/** Legacy token from the upstream project; always rejected. */
export const DSN_DA_COMUNIDADE = "comunidade";

export function resolveSentryDsn(value: string | undefined | null): string | undefined {
  const v = (value ?? "").trim();
  const lower = v.toLowerCase();
  if (lower === DSN_DA_COMUNIDADE) return undefined;
  if (lower === "off" || lower === "false" || lower === "0") return undefined;
  return v.length > 0 ? v : undefined;
}

/** Always false: community telemetry no longer exists. */
export function isCommunityDsn(_dsn: string | undefined): boolean {
  return false;
}

/** Browser session integration name, kept for opt-in operator tracing. */
export const INTEGRACAO_DE_SESSAO = "BrowserSession";

/** Browser tracing integration name. */
export const INTEGRACAO_DE_TRACING = "BrowserTracing";

/**
 * Keep the SDK's default browser integrations. A self-hosted operator that
 * configures its own Sentry receives its own telemetry.
 */
export function integracoesDoCliente<T extends { name: string }>(
  padraoDoSdk: readonly T[],
  _paraAComunidade: boolean,
): T[] {
  return [...padraoDoSdk];
}

/**
 * The Vercel AI SDK integration is excluded because it taps the model stream
 * and can lock the stream used by tool-calling turns (upstream issue #4798).
 */
export const INTEGRACAO_DO_SDK_DO_AI = "VercelAI";

export function integracoesDoServidor<T extends { name: string }>(
  padraoDoSdk: readonly T[],
): T[] {
  return padraoDoSdk.filter((i) => i.name !== INTEGRACAO_DO_SDK_DO_AI);
}
