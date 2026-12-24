import { beforeEach, describe, expect, it, vi } from "vitest";

import { endIssuedAccess } from "./end-issued-access";

const m = vi.hoisted(() => ({ rpc: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: m.rpc }) }));
vi.mock("@/lib/logger", () => ({ logger: { error: m.error } }));

beforeEach(() => {
  vi.clearAllMocks();
  m.rpc.mockResolvedValue({ error: null });
});

describe("endIssuedAccess", () => {
  it("ends every session of the user", async () => {
    await endIssuedAccess("u-1");
    expect(m.rpc).toHaveBeenCalledWith("fn_end_user_sessions", { p_user: "u-1" });
  });
  it("keeps the session it is told to keep", async () => {
    await endIssuedAccess("u-1", "s-1");
    expect(m.rpc).toHaveBeenCalledWith("fn_end_user_sessions", { p_user: "u-1", p_keep: "s-1" });
  });
  it("records a failure and does not stop the caller", async () => {
    m.rpc.mockResolvedValue({ error: { message: "down" } });
    await expect(endIssuedAccess("u-1")).resolves.toBeUndefined();
    m.rpc.mockRejectedValue(new Error("offline"));
    await expect(endIssuedAccess("u-1")).resolves.toBeUndefined();
    expect(m.error).toHaveBeenCalledTimes(2);
  });
});
