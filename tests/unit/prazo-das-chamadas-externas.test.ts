/** Outbound calls carry their own deadline: a provider that hangs cannot hang the caller. */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as CronAuth from "@/lib/auth/cron-auth";

import { verificationChallenge } from "@/lib/channels/meta/webhook";

const creds = { accountId: "a", apiKey: "k", baseUrl: "https://zernio.invalid/api", source: "session" };
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/channels/zernio/credentials", () => ({
  resolveZernioCreds: async () => creds,
  zernioCredsFromEnv: () => creds,
}));
vi.mock("@/lib/auth/cron-auth", async (original) => {
  const real = await original<typeof CronAuth>();
  return { ...real, timingSafeStringEqual: vi.fn(real.timingSafeStringEqual) };
});

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
  ok: true,
  status: 200,
  headers: { get: () => "application/json" },
  json: async () => ({ success: true, data: { messageId: "m" }, sessions: [] }),
}));

beforeAll(() => vi.stubGlobal("fetch", fetchMock));
beforeEach(() => fetchMock.mockClear());

const signalOfLastCall = () => fetchMock.mock.calls.at(-1)?.[1]?.signal;

describe("deadline on outbound calls", () => {
  it("Zernio free-form send", async () => {
    const { zernioAdapter } = await import("@/lib/channels/adapters/zernio");
    await zernioAdapter.send({
      organizationId: "o",
      sessionRef: "a",
      providerConversationId: "c",
      to: "x",
      body: "hi",
    } as never);
    expect(signalOfLastCall()).toBeInstanceOf(AbortSignal);
  });

  it("Zernio template send", async () => {
    const { zernioAdapter } = await import("@/lib/channels/adapters/zernio");
    await zernioAdapter.sendTemplate!({
      organizationId: "o",
      sessionRef: "a",
      to: "x",
      name: "n",
      language: "pt_BR",
      values: {},
    } as never);
    expect(signalOfLastCall()).toBeInstanceOf(AbortSignal);
  });

  it("WaCalls", async () => {
    const { WacallsClient } = await import("@/lib/wacalls/client");
    await new WacallsClient("http://wacalls.invalid", "t").listSessions();
    expect(signalOfLastCall()).toBeInstanceOf(AbortSignal);
  });

  it("ARI REST", async () => {
    const { answerChannel } = await import("@/lib/voip/ariClient");
    await answerChannel("c1");
    expect(signalOfLastCall()).toBeInstanceOf(AbortSignal);
  });
});

describe("Meta webhook verify_token", () => {
  const params = (token: string) =>
    new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": token, "hub.challenge": "42" });

  it("is compared in constant time", async () => {
    const { timingSafeStringEqual } = await import("@/lib/auth/cron-auth");
    expect(verificationChallenge(params("secret"), "secret")).toBe("42");
    expect(timingSafeStringEqual).toHaveBeenCalledWith("secret", "secret");
    expect(verificationChallenge(params("secreT"), "secret")).toBeNull();
    expect(verificationChallenge(new URLSearchParams({ "hub.mode": "subscribe" }), "secret")).toBeNull();
  });
});
