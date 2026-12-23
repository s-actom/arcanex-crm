import { beforeEach, describe, expect, it, vi } from "vitest";
import { headers } from "next/headers";

import {
  AUTH_LIMITS,
  authRateLimited,
  bloqueioProgressivoDeConta,
  contaBloqueadaPorFalhas,
  liberarBloqueioProgressivo,
  registrarFalhaDeLogin,
} from "@/lib/auth/rate-limit";

vi.mock("next/headers", () => ({ headers: vi.fn() }));

/** The next calls come from `ip`; `null` is an install that sees no client address. */
function from(ip: string | null) {
  vi.mocked(headers).mockResolvedValue({ get: (k: string) => (k === "x-forwarded-for" ? ip : null) } as never);
}

/** One wrong password, as the login action counts it. `false` = refused before the provider. */
async function guess(email: string): Promise<boolean> {
  if (
    (await contaBloqueadaPorFalhas(email, AUTH_LIMITS.login)) ||
    (await bloqueioProgressivoDeConta(email)).bloqueado
  ) {
    return false;
  }
  await registrarFalhaDeLogin(email, AUTH_LIMITS.login);
  return true;
}

/** A whole UTC day with one try a minute from the addresses `address(minute)`; how many reached the provider. */
async function day(email: string, address: (minute: number) => string | null): Promise<number> {
  const start = Date.parse("2026-03-01T00:00:00Z");
  let reached = 0;
  for (let minute = 0; minute < 1440; minute++) {
    vi.setSystemTime(start + minute * 60_000);
    from(address(minute));
    if (await guess(email)) reached++;
  }
  return reached;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

describe("password login: strangers do not lock the owner out", () => {
  it("one stranger's connection, all day, leaves the owner's connection open", async () => {
    expect(await day("a@example.test", () => "198.51.100.1")).toBe(57);
    from("203.0.113.9");
    expect(await guess("a@example.test")).toBe(true);
  });

  it("any number of connections is still capped per account", async () => {
    const reached = await day("b@example.test", (m) => `10.0.${m >> 8}.${m & 255}`);
    expect(reached).toBeGreaterThanOrEqual(200);
    expect(reached).toBeLessThanOrEqual(248);
    from("203.0.113.9");
    expect(await guess("b@example.test")).toBe(false);
  });

  it("says when the account ceiling closes, for the audit trail", async () => {
    vi.setSystemTime(Date.parse("2026-03-02T00:00:00Z"));
    const events = [];
    for (let i = 0; i < 200; i++) {
      from(`10.3.0.${i}`);
      events.push(await registrarFalhaDeLogin("f@example.test", AUTH_LIMITS.login));
    }
    expect(events.slice(0, 199)).toEqual(Array(199).fill(null));
    expect(events[199]).toMatchObject({ acao: "auth.login_bloqueio_30min", segundos: 1800 });
  });

  it("without a client address the account keeps the old limit", async () => {
    expect(await day("c@example.test", () => null)).toBe(57);
  });

  it("choosing a new password by e-mail opens the account again", async () => {
    await day("d@example.test", (m) => `10.1.${m >> 8}.${m & 255}`);
    from("203.0.113.9");
    await liberarBloqueioProgressivo("d@example.test");
    expect(await guess("d@example.test")).toBe(true);
  });
});

describe("password reset requests", () => {
  const ask = (ip: string) => {
    from(ip);
    return authRateLimited("reset", "e@example.test", AUTH_LIMITS.reset);
  };

  it("a stranger spends their own three, not the owner's", async () => {
    vi.setSystemTime(Date.parse("2026-04-01T10:00:00Z"));
    for (let i = 0; i < 3; i++) expect(await ask("198.51.100.2")).toBe(false);
    for (let i = 0; i < 20; i++) expect(await ask("198.51.100.2")).toBe(true);
    expect(await ask("203.0.113.9")).toBe(false);
  });

  it("however many connections ask, one inbox gets at most nine an hour", async () => {
    vi.setSystemTime(Date.parse("2026-04-02T10:00:00Z"));
    let sent = 0;
    for (let i = 0; i < 100; i++) if (!(await ask(`10.2.0.${i}`))) sent++;
    expect(sent).toBe(9);
  });
});
