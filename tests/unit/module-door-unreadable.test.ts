/**
 * OUT-05 — a module door that cannot READ the module's state says so (503 on the API,
 * the error screen on a page). 404/409 stay for a module that really is off.
 */
import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ down: false }));
const answer = () =>
  db.down ? { data: null, error: { message: "TypeError: fetch failed" } } : { data: [], error: null };
const query = () => {
  const q: Record<string, unknown> = {
    then: (done: (v: unknown) => unknown) => Promise.resolve(answer()).then(done),
  };
  for (const m of ["select", "in", "eq", "limit", "maybeSingle"]) q[m] = () => q;
  return q;
};
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: query }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const req = "req-1";
beforeEach(() => {
  db.down = false;
});

const doors: [string, () => Promise<Response | null>][] = [
  ["propostas", async () => (await import("@/lib/propostas/porta")).sePropostasDesligadas("o", req)],
  ["cold call", async () => (await import("@/lib/cold-call/modulo")).seColdCallDesligado(req)],
  ["setores", async () => (await import("@/lib/atendimento/setores-modulo")).seSetoresDesligado(req)],
  ["avisos", async () => (await import("@/lib/avisos/modulo")).seAvisosDesligado(req)],
  ["b2b", async () => (await import("@/lib/crm-b2b/route-helpers")).seModuloB2bDesligado(req)],
  ["agencias", async () => (await import("@/lib/agencias/modulo")).seAgenciasDesligado(req)],
  ["banco externo", async () => (await import("@/app/api/v1/external-db/_falha")).seModuloDesligado(req)],
  [
    "amigo",
    async () => (await import("@/app/api/v1/integrations/amigo/_shared")).moduloIndisponivel(req),
  ],
];

describe.each(doors)("%s door", (_name, door) => {
  it("answers 404 when the module is off", async () => {
    expect((await door())?.status).toBe(404);
  });
  it("answers 503 service_unavailable when the state cannot be read", async () => {
    db.down = true;
    const res = await door();
    expect(res?.status).toBe(503);
    expect((await res!.json()).error.code).toBe("service_unavailable");
  });
});

describe("page door", () => {
  it("is not-found for a module that is off and an error for one that cannot be read", async () => {
    const { telaSemModulo } = await import("@/lib/instalacao/porta-de-modulo");
    await expect(telaSemModulo()).rejects.toThrow("NEXT_NOT_FOUND");
    db.down = true;
    await expect(telaSemModulo()).rejects.toThrow(/could not be read/);
  });
});

/** Every file that refuses because a module is off must tell the two apart. */
describe("no door refuses without checking the read", () => {
  it.each(
    readFileSync("tests/unit/module-door-files.txt", "utf8").split("\n").filter(Boolean),
  )("%s", (file) => {
    expect(readFileSync(file, "utf8")).toContain("@/lib/instalacao/porta-de-modulo");
  });
});
