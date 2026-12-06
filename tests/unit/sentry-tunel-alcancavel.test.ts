// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { isPublicPath } from "@/lib/auth/public-paths";
import {
  CAMINHO_DO_TUNEL,
  TETO_DO_ENVELOPE_EM_BYTES,
  TETO_POR_IP,
  recusaDoTunelDoSentry,
} from "@/lib/sentry/tunel";

/**
 * The Sentry tunnel is a Next rewrite that `proxy.ts` reaches first. Without a
 * public-path entry, the browser error envelope would be redirected to /login.
 * The tunnel only accepts the operator's own DSN — never a project/community
 * endpoint.
 */
const DSN = "https://public@o123.ingest.us.sentry.io/456";
const QUERY = "o=123&p=456&r=us";
const DSN_SEM_REGIAO = "https://public@o123.ingest.sentry.io/456";

vi.hoisted(() => {
  process.env.SENTRY_DSN = "https://public@o123.ingest.us.sentry.io/456";
});

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
  }),
}));

const RAIZ = process.cwd();

let ipSequencial = 0;
function envelope(
  caminhoComQuery: string,
  { metodo = "POST", tamanho = "2", ip }: { metodo?: string; tamanho?: string | null; ip?: string } = {},
): NextRequest {
  const headers = new Headers({ "x-forwarded-for": ip ?? `203.0.113.${++ipSequencial}` });
  if (tamanho !== null) headers.set("content-length", tamanho);
  return new NextRequest(`https://crm.exemplo${caminhoComQuery}`, {
    method: metodo,
    headers,
    body: metodo === "GET" ? undefined : "{}",
  });
}

function rotaDoTunel(): string {
  const config = fs.readFileSync(path.join(RAIZ, "next.config.ts"), "utf8");
  const rota = config.match(/tunnelRoute:\s*"([^"]+)"/)?.[1];
  if (!rota) throw new Error("tunnelRoute não encontrado em next.config.ts");
  return rota;
}

describe("túnel do Sentry alcançável sem sessão", () => {
  it("o caminho configurado em tunnelRoute é público", () => {
    expect(isPublicPath(rotaDoTunel())).toBe(true);
  });

  it("a guarda do proxy vigia o mesmo caminho do tunnelRoute", () => {
    expect(CAMINHO_DO_TUNEL).toBe(rotaDoTunel());
  });

  it("POST do envelope sem sessão não vira 3xx para /login", async () => {
    const { proxy } = await import("@/proxy");
    const r = await proxy(envelope(`${rotaDoTunel()}?${QUERY}`));
    expect(r.status).toBe(200);
    expect(r.headers.get("location")).toBeNull();
  });

  it("a entrada é ancorada — não abre sub-path nem vizinho", () => {
    expect(isPublicPath("/monitoring/x")).toBe(false);
    expect(isPublicPath("/monitoringx")).toBe(false);
    expect(isPublicPath("/app/monitoring")).toBe(false);
  });
});

describe("guarda do túnel: só o DSN do operador, com teto", () => {
  const recusa = (req: NextRequest, dsn: string | undefined = DSN) =>
    recusaDoTunelDoSentry(req, dsn);

  it("o envelope do DSN do operador passa", async () => {
    expect(await recusa(envelope(`/monitoring?${QUERY}`))).toBeNull();
    expect(await recusa(envelope("/monitoring?o=123&p=456"), DSN_SEM_REGIAO)).toBeNull();
  });

  it("telemetria desligada, token legado ou DSN fora do Sentry SaaS: 404", async () => {
    for (const dsn of [undefined, "", "off", "comunidade", "https://k@sentry.exemplo.com/1"]) {
      const r = await recusaDoTunelDoSentry(envelope(`/monitoring?${QUERY}`), dsn);
      expect(r?.status, String(dsn)).toBe(404);
    }
  });

  it("projeto, organização ou região que não são os do DSN: 404", async () => {
    for (const query of ["o=1&p=2&r=us", "o=123&p=2&r=us", "o=1&p=456&r=us", "o=123&p=456&r=de", "o=123&p=456"]) {
      expect((await recusa(envelope(`/monitoring?${query}`)))?.status, query).toBe(404);
    }
    expect((await recusa(envelope("/monitoring?o=123&p=456&r=us"), DSN_SEM_REGIAO))?.status).toBe(404);
  });

  it("parâmetro repetido: 404", async () => {
    for (const extra of ["o=1", "p=2", "r=de"]) {
      const req = envelope(`/monitoring?${QUERY}&${extra}`);
      expect((await recusa(req))?.status, extra).toBe(404);
    }
  });

  it("só POST (405)", async () => {
    const r = await recusa(envelope(`/monitoring?${QUERY}`, { metodo: "GET" }));
    expect(r?.status).toBe(405);
    expect(r?.headers.get("allow")).toBe("POST");
  });

  it("tamanho não declarado: 411; acima do teto: 413", async () => {
    const q = `/monitoring?${QUERY}`;
    expect((await recusa(envelope(q, { tamanho: null })))?.status).toBe(411);
    expect((await recusa(envelope(q, { tamanho: String(TETO_DO_ENVELOPE_EM_BYTES + 1) })))?.status).toBe(413);
    expect(await recusa(envelope(q, { tamanho: String(TETO_DO_ENVELOPE_EM_BYTES) }))).toBeNull();
  });

  it("rajada do mesmo IP: 429 depois do teto, outro IP segue", async () => {
    const q = `/monitoring?${QUERY}`;
    for (let i = 0; i < TETO_POR_IP; i++) {
      expect(await recusa(envelope(q, { ip: "198.51.100.7" }))).toBeNull();
    }
    const estourou = await recusa(envelope(q, { ip: "198.51.100.7" }));
    expect(estourou?.status).toBe(429);
    expect(estourou?.headers.get("retry-after")).not.toBeNull();
    expect(await recusa(envelope(q, { ip: "198.51.100.8" }))).toBeNull();
  });

  it("o proxy aplica a guarda antes da lista pública", async () => {
    const { proxy } = await import("@/proxy");
    const r = await proxy(envelope("/monitoring?o=1&p=2&r=us"));
    expect(r.status).toBe(404);
  });
});
