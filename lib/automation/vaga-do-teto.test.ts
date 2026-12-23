import { beforeEach, describe, expect, it, vi } from "vitest";

const registrar = vi.hoisted(() => vi.fn());
vi.mock("@/lib/agent-engine/pacing/ledger-supabase", () => ({ registrarEnvioNoLedger: registrar }));

import { fecharVaga } from "@/lib/automation/vaga-do-teto";

const apagadas: string[] = [];
const admin = {
  from: () => {
    const q = {
      delete: () => q,
      eq: (c: string, v: string) => (c === "id" ? (apagadas.push(v), q) : q),
      then: (ok: (r: unknown) => unknown) => ok({ error: null }),
    };
    return q;
  },
} as never;

beforeEach(() => {
  vi.clearAllMocks();
  apagadas.length = 0;
});

describe("fecharVaga", () => {
  it("does not count a taken slot twice", async () => {
    await fecharVaga(admin, "o", "s", { reservaId: "r1" }, true);
    expect(registrar).not.toHaveBeenCalled();
    expect(apagadas).toEqual([]);
  });
  it("gives the slot back when nothing left", async () => {
    await fecharVaga(admin, "o", "s", { reservaId: "r1" }, false);
    expect(apagadas).toEqual(["r1"]);
  });
  it("counts a send that had no slot, only if it left", async () => {
    await fecharVaga(admin, "o", "s", {}, true);
    await fecharVaga(admin, "o", "s", {}, false);
    expect(registrar).toHaveBeenCalledTimes(1);
  });
});
