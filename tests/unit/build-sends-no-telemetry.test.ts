import { expect, it, vi } from "vitest";

const { withSentryConfig } = vi.hoisted(() => ({ withSentryConfig: vi.fn((config: unknown) => config) }));
vi.mock("@sentry/nextjs/config", () => ({ withSentryConfig }));

// The plugin's own telemetry is on by default and goes to sentry.io on every build,
// with the name of the project, also when the operator has no Sentry.
it("a build sends nothing to Sentry about itself", async () => {
  await import("../../next.config");
  expect(withSentryConfig).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ telemetry: false }));
});
