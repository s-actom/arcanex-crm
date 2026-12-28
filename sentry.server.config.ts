// This file configures the initialization of Sentry on the server.
// The config you add here will be used whenever the server handles a request.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";
import { resolveSentryDsn, integracoesDoServidor } from "./lib/sentry/dsn";
import { opcoesDePrivacidade } from "./lib/sentry/privacidade";

const sentryDsn = resolveSentryDsn(process.env.SENTRY_DSN);

// Sem DSN, sem Sentry: `init` com `dsn: undefined` ainda cria cliente e instala
// integrações (o SDK só para de ENVIAR), e uma delas — a do AI SDK — é a que
// trava a assinatura (#4798). Com `SENTRY_DSN=off` o processo fica sem
// instrumentação nenhuma: nem envio, nem hook, nem span.
if (sentryDsn) {
  Sentry.init({
    dsn: sentryDsn,

    tracesSampleRate: 1,

    // A integração do AI SDK fica de fora nos DOIS casos: é ela que troca o
    // `result.stream` por um stream espiado e trava o `streamText` com tools da
    // assinatura. O porquê, com arquivo e linha, está em `integracoesDoServidor`.
    integrations: integracoesDoServidor,

    // Coleta restrita + scrub, num ponto só (Sentry 11 coleta amplo por default).
    ...opcoesDePrivacidade,
  });
}

// Transparência de telemetria: uma linha no boot dizendo o que está ativo e como
// desligar. Evita "telemetria silenciosa" num projeto open source self-host.
if (!sentryDsn) {
  console.info("[telemetry] Disabled (SENTRY_DSN empty) — no error reports are sent.");
} else {
  console.info("[telemetry] Error reports go only to the operator's own SENTRY_DSN.");
}
