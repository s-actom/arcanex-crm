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
/** `email ip` pairs where the account has already signed in. */
const known = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/auth/known-network", () => ({
  isKnownNetwork: async (email: string, ip: string) => known.has(`${email} ${ip}`),
}));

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

describe("password login: the known network always gets in, unknown ones share one ceiling", () => {
  const OWNER = "203.0.113.9";
  const rotating = (m: number) => `10.0.${m >> 8}.${m & 255}`;

  it("strangers, however many networks, get the old 57 a day and never shut the known one", async () => {
    known.add(`a@example.test ${OWNER}`);
    expect(await day("a@example.test", rotating)).toBe(57);
    from(OWNER);
    expect(await guess("a@example.test")).toBe(true);
    from("198.51.100.7");
    expect(await guess("a@example.test")).toBe(false);
  });

  it("an IPv6 /56 that keeps changing /64 is one crowd of strangers", async () => {
    known.add(`b@example.test ${OWNER}`);
    expect(await day("b@example.test", (m) => `2001:db8:1:${(m % 256).toString(16)}::1`)).toBe(57);
    from(OWNER);
    expect(await guess("b@example.test")).toBe(true);
  });

  it("the known network is counted on its own: capped at 57, spending nothing of the others", async () => {
    known.add(`f@example.test ${OWNER}`);
    expect(await day("f@example.test", () => OWNER)).toBe(57);
    from("198.51.100.8");
    expect(await guess("f@example.test")).toBe(true);
  });

  it("the thirty-minute step is reported once strangers from many networks reach it", async () => {
    vi.setSystemTime(Date.parse("2026-03-02T00:00:00Z"));
    const events = [];
    for (let i = 0; i < 10; i++) {
      from(`10.3.0.${i}`);
      events.push(await registrarFalhaDeLogin("g@example.test", AUTH_LIMITS.login));
    }
    expect(events.at(-1)).toMatchObject({ acao: "auth.login_bloqueio_30min", segundos: 1800 });
  });

  it("without a client address the account keeps the old limit", async () => {
    expect(await day("c@example.test", () => null)).toBe(57);
  });

  it("choosing a new password by e-mail opens the account again", async () => {
    await day("d@example.test", rotating);
    from("198.51.100.9");
    await liberarBloqueioProgressivo("d@example.test");
    expect(await guess("d@example.test")).toBe(true);
  });
});

describe("password reset requests", () => {
  const ask = (ip: string) => {
    from(ip);
    return authRateLimited("reset", "e@example.test", AUTH_LIMITS.reset);
  };

  it("unknown networks share three an hour; the owner's known one keeps its own three", async () => {
    known.add("e@example.test 203.0.113.9");
    vi.setSystemTime(Date.parse("2026-04-02T10:00:00Z"));
    let sent = 0;
    for (let i = 0; i < 100; i++) if (!(await ask(`10.2.0.${i}`))) sent++;
    expect(sent).toBe(3);
    for (let i = 0; i < 3; i++) expect(await ask("203.0.113.9")).toBe(false);
    expect(await ask("203.0.113.9")).toBe(true);
  });
});
