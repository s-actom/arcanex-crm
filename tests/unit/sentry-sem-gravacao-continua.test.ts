/**
 * The installer says there is no continuous session recording. This is what the
 * browser actually asks Sentry for once the operator sets their own DSN.
 */
import { describe, expect, it, vi } from "vitest";

const init = vi.hoisted(() => vi.fn());
vi.mock("@sentry/nextjs", () => ({
  init,
  replayIntegration: () => ({ name: "Replay" }),
  getReplay: () => undefined,
  captureRouterTransitionStart: () => undefined,
}));
vi.mock("@/lib/sentry/dsn", async (original) => ({
  ...(await original<typeof import("@/lib/sentry/dsn")>()),
  resolveSentryDsn: () => "https://key@sentry.example/1",
}));

describe("browser telemetry", () => {
  it("records no session unless an error happens", async () => {
    await import("@/instrumentation-client");
    expect(init).toHaveBeenCalledTimes(1);
    expect(init.mock.calls[0]![0]).toMatchObject({
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 1,
    });
  });
});
