import { describe, expect, it, vi } from "vitest";

import { sessionSees } from "./session-sees";

const restrictedRead = (code: string) => {
  const session = {
    rpc: async () => ({ data: [], error: null }),
    from: () => ({
      select: () => ({ eq: () => ({ in: async () => ({ data: null, error: { code, message: "x" } }) }) }),
    }),
  };
  return { organizationId: "11111111-1111-4111-8111-111111111111", role: "agent", session } as never;
};

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }));

describe("a restricted session asking about one record", () => {
  it("answers not found for a malformed id", async () => {
    await expect(sessionSees(restrictedRead("22P02"), "contacts", "abc")).resolves.toBe(false);
  });

  it("still fails on any other read error", async () => {
    await expect(sessionSees(restrictedRead("57014"), "contacts", "abc")).rejects.toThrow(/read_failed/);
  });
});
