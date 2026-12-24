// @vitest-environment node
/**
 * Runs the real thin driver against a fake TNS listener that answers CONNECT with
 * a REDIRECT packet, and checks which sockets the driver actually opens.
 *
 * The guard forbids loopback, so the fake listener lives on `::1` and only that
 * literal is allowed by the mock. Everything else goes through the real policy.
 */
import { createServer, type Server, type Socket } from "node:net";

// @ts-expect-error -- internal module of the pinned driver, ships no types
import NTTCP from "oracledb/lib/thin/sqlnet/ntTcp.js";
import oracledb from "oracledb";
import { afterEach, describe, expect, it, vi } from "vitest";

// Taken before the guard is imported: the method as the driver ships it.
const semGuarda = vi.hoisted(() => ({ ntConnect: undefined as unknown }));
vi.hoisted(() => {
  const requerer = process.getBuiltinModule("node:module").createRequire(import.meta.url);
  semGuarda.ntConnect = requerer("oracledb/lib/thin/sqlnet/ntTcp.js").prototype.ntConnect;
});

vi.mock("../../guardas", async (importarOriginal) => {
  const real = await importarOriginal<typeof import("../../guardas")>();
  return {
    ...real,
    validarHostDeBanco: async (host: string) =>
      // `pinned.invalid` never resolves in real DNS: reaching it proves the guard's IP was dialled.
      host === "::1" || host === "pinned.invalid"
        ? { ok: true as const, enderecos: ["::1"] }
        : real.validarHostDeBanco(host),
  };
});

import { fecharTodosOsPoolsOracle, obterPoolOracle, testarConexaoOracle } from "./conexao";
import type { ConexaoExterna } from "../../types";

const REDIRECT = 5;

function pacoteRedirect(descritor: string): Buffer {
  const dados = Buffer.from(descritor, "ascii");
  const pacote = Buffer.alloc(10 + dados.length);
  pacote.writeUInt16BE(pacote.length, 0);
  pacote.writeUInt8(REDIRECT, 4);
  pacote.writeUInt16BE(dados.length, 8);
  dados.copy(pacote, 10);
  return pacote;
}

interface Falso {
  porta: number;
  bytes: () => number;
}

const abertos: Array<{ servidor: Server; sockets: Set<Socket> }> = [];

async function ouvir(endereco: string, aoReceber: (s: Socket) => void): Promise<Falso> {
  let recebidos = 0;
  const sockets = new Set<Socket>();
  const servidor = createServer((s) => {
    sockets.add(s);
    s.on("error", () => undefined);
    s.on("data", (d) => {
      recebidos += d.length;
      aoReceber(s);
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, endereco, ok));
  abertos.push({ servidor, sockets });
  return { porta: (servidor.address() as { port: number }).port, bytes: () => recebidos };
}

/** A target that only counts bytes and hangs up. */
const alvo = (endereco: string) => ouvir(endereco, (s) => s.destroy());

/** The registered server: answers every CONNECT with a REDIRECT. */
const listener = (descritor: string) => ouvir("::1", (s) => s.write(pacoteRedirect(descritor)));

function conexao(porta: number, extra: Partial<ConexaoExterna> = {}): ConexaoExterna {
  return {
    id: `conn-${porta}`,
    organizationId: "org-1",
    dbType: "oracle",
    label: "Fake",
    host: "::1",
    port: porta,
    database: "XEPDB1",
    username: "scott",
    password: "test-only",
    sslMode: "disable",
    maxRows: 200,
    maxFilters: 20,
    maxResponseBytes: 30_000,
    chaveDoCliente: null,
    sourceMode: "all",
    fontes: [],
    versao: "v1",
    ...extra,
  };
}

const endereco = (host: string, porta: number, extra = "", protocolo = "TCP") =>
  `(ADDRESS=(PROTOCOL=${protocolo})(HOST=${host})(PORT=${porta})${extra})`;

afterEach(async () => {
  await fecharTodosOsPoolsOracle();
  for (const { servidor, sockets } of abertos.splice(0)) {
    for (const s of sockets) s.destroy();
    await new Promise((ok) => servidor.close(ok));
  }
});

describe("oracle network guard", () => {
  it.each([
    ["IPv4 literal", (p: number) => endereco("127.0.0.1", p)],
    ["name resolved by DNS", (p: number) => endereco("127.1", p)],
    ["decimal IPv4 form", (p: number) => endereco("2130706433", p)],
    ["IPv4-mapped IPv6", (p: number) => endereco("::ffff:127.0.0.1", p)],
    ["easy connect string", (p: number) => `127.0.0.1:${p}/XEPDB1`],
    [
      "address list",
      (p: number) =>
        `(DESCRIPTION=(ADDRESS_LIST=${endereco("127.0.0.1", p)}${endereco("127.1", p)})(CONNECT_DATA=(SERVICE_NAME=XEPDB1)))`,
    ],
    [
      "source route",
      (p: number) =>
        `(DESCRIPTION=(SOURCE_ROUTE=yes)${endereco("127.0.0.1", p)}${endereco("::1", 1)}(CONNECT_DATA=(SERVICE_NAME=XEPDB1)))`,
    ],
  ])("never opens a redirect to a forbidden address: %s", async (_nome, descritor) => {
    const proibido = await alvo("127.0.0.1");
    const servidor = await listener(descritor(proibido.porta));

    const resultado = await testarConexaoOracle(conexao(servidor.porta));

    expect(servidor.bytes()).toBeGreaterThan(0);
    expect(proibido.bytes()).toBe(0);
    expect(resultado).toMatchObject({ ok: false, erro: expect.stringContaining("network guard") });
  });

  it("refuses a redirect to the cloud metadata address", async () => {
    const servidor = await listener(endereco("169.254.169.254", 80));

    const resultado = await testarConexaoOracle(conexao(servidor.porta));

    expect(resultado).toMatchObject({ ok: false, erro: expect.stringContaining("network guard") });
  });

  it("refuses a redirect that brings its own HTTPS proxy", async () => {
    const proibido = await alvo("127.0.0.1");
    const servidor = await listener(
      endereco("::1", 1, `(HTTPS_PROXY=127.0.0.1)(HTTPS_PROXY_PORT=${proibido.porta})`, "TCPS"),
    );

    const resultado = await testarConexaoOracle(conexao(servidor.porta));

    expect(proibido.bytes()).toBe(0);
    expect(resultado).toMatchObject({ ok: false, erro: expect.stringContaining("network guard") });
  });

  it("guards pooled connections too", async () => {
    const proibido = await alvo("127.0.0.1");
    const servidor = await listener(endereco("127.0.0.1", proibido.porta));

    const pool = await obterPoolOracle(conexao(servidor.porta));

    await expect(pool.getConnection()).rejects.toThrow("network guard");
    expect(proibido.bytes()).toBe(0);
  });

  it("guards the first connection, not only the redirect", async () => {
    const proibido = await alvo("127.0.0.1");

    const resultado = await testarConexaoOracle(conexao(proibido.porta, { host: "127.0.0.1" }));

    expect(proibido.bytes()).toBe(0);
    expect(resultado).toMatchObject({ ok: false, erro: expect.stringContaining("network guard") });
  });

  it("dials the address the guard validated, not the name", async () => {
    const no = await alvo("::1");
    const transporte = new NTTCP({});

    await transporte.ntConnect({ host: "pinned.invalid", port: no.porta });

    expect(transporte.connected).toBe(true);
    transporte.stream.destroy();
  });

  it("contacts no server when the driver runs a copy without the guard", async () => {
    const proibido = await alvo("127.0.0.1");
    const servidor = await listener(endereco("127.0.0.1", proibido.porta));
    vi.resetModules();
    const semProva = await import("./conexao"); // fresh module: nothing proven yet
    const guardado = NTTCP.prototype.ntConnect;
    NTTCP.prototype.ntConnect = semGuarda.ntConnect; // what a second copy looks like to the driver
    try {
      const resultado = await semProva.testarConexaoOracle(conexao(servidor.porta));
      expect(resultado).toMatchObject({ ok: false, erro: expect.stringContaining("is not active") });
      const pool = semProva.obterPoolOracle(conexao(servidor.porta));
      await expect(pool).rejects.toThrow("is not active");
      expect(servidor.bytes()).toBe(0);
      expect(proibido.bytes()).toBe(0);
    } finally {
      NTTCP.prototype.ntConnect = guardado;
    }
  });

  it("keeps trying the other addresses of a list after refusing one", async () => {
    const proibido = await alvo("127.0.0.1");
    const permitido = await alvo("::1");

    await expect(
      oracledb.getConnection({
        user: "scott",
        password: "test-only",
        connectString: `(DESCRIPTION=(ADDRESS_LIST=${endereco("127.0.0.1", proibido.porta)}${endereco("::1", permitido.porta)})(CONNECT_DATA=(SERVICE_NAME=XEPDB1)))`,
      }),
    ).rejects.toThrow();

    expect(proibido.bytes()).toBe(0);
    expect(permitido.bytes()).toBeGreaterThan(0);
  });

  it("refuses to load when the driver no longer has the hook point", async () => {
    const original = NTTCP.prototype.ntConnect;
    delete NTTCP.prototype.ntConnect;
    vi.resetModules();
    try {
      await expect(import("./guarda-de-rede")).rejects.toThrow("could not be installed");
    } finally {
      NTTCP.prototype.ntConnect = original;
    }
  });

  it("still follows a redirect to an allowed address", async () => {
    const outroNo = await alvo("::1");
    const servidor = await listener(endereco("::1", outroNo.porta));

    const resultado = await testarConexaoOracle(conexao(servidor.porta));

    expect(outroNo.bytes()).toBeGreaterThan(0);
    expect(resultado.ok).toBe(false); // the fake node hangs up; no real database here
    expect(resultado).not.toMatchObject({ erro: expect.stringContaining("network guard") });
  });
});
