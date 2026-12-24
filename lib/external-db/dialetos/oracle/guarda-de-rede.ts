/**
 * Network guard for every socket the Oracle thin driver opens.
 *
 * Validating the registered host is not enough for Oracle: a server may answer
 * CONNECT with a REDIRECT packet, and the driver then dials whatever address it
 * was given. The driver has no option or hook for this, so we wrap the single
 * method all of its sockets go through (first connection, redirect, address
 * list, retry, HTTPS proxy) and apply the same policy as `validarHostDeBanco`.
 *
 * The validated IP is the one dialled, so DNS cannot change in between. Only the
 * socket address is replaced; TLS still matches the certificate against the host
 * name. A redirect to another node in the same private network keeps working.
 *
 * This reaches into an internal module of `oracledb`, pinned to an exact version
 * in `package.json`. `guarda-de-rede.test.ts` runs the real driver and fails if
 * an upgrade moves the method.
 *
 * A bundler could also hand us a different copy of that module than the one the
 * driver runs, leaving the guard installed and useless. `exigirGuardaNoDriver`
 * proves otherwise before the first real connection: it asks the driver for a
 * fixed forbidden address and expects our refusal. Checking after a real
 * connection opened would be too late, as a redirect to a non-Oracle target
 * never opens one.
 */
// @ts-expect-error -- internal module of the pinned driver, ships no types
import NTTCP from "oracledb/lib/thin/sqlnet/ntTcp.js";
import oracledb from "oracledb";

import { validarHostDeBanco } from "../../guardas";

interface EnderecoDoDriver {
  host: string;
  httpsProxy?: string;
}

type NtConnect = (this: { atts: { httpsProxy?: string } }, endereco: EnderecoDoDriver) => Promise<void>;

/** Every refusal carries this, so the self-check can tell ours from a network error. */
const MARCA = "Oracle network guard";

const INSTALADA = Symbol.for("external-db.oracle.network-guard");

function instalarGuardaDeRede(): void {
  const prototipo = (NTTCP as { prototype?: { ntConnect?: NtConnect & { [INSTALADA]?: true } } }).prototype;
  const original = prototipo?.ntConnect;
  // Fail closed: without the hook point no Oracle connection may be opened.
  if (!prototipo || typeof original !== "function") {
    throw new Error(`${MARCA} could not be installed: unsupported oracledb version`);
  }
  if (original[INSTALADA]) return;

  const protegido: NtConnect = async function (endereco) {
    // A proxy would resolve the destination out of our reach. We never configure
    // one, so it can only come from what the server sent.
    if (endereco.httpsProxy || this.atts.httpsProxy) {
      throw new Error(`${MARCA}: HTTPS proxy is not allowed`);
    }
    const alvo = await validarHostDeBanco(endereco.host);
    const ip = alvo.ok ? alvo.enderecos[0] : undefined;
    if (ip === undefined) {
      throw new Error(`${MARCA}: destination refused (${alvo.ok ? "dns_vazio" : alvo.motivo})`);
    }
    await original.call(this, { ...endereco, host: ip });
  };
  prototipo.ntConnect = Object.assign(protegido, { [INSTALADA]: true as const });
}

instalarGuardaDeRede();

async function provarGuarda(): Promise<void> {
  try {
    const conexao = await oracledb.getConnection({
      user: "guard_check",
      password: "guard_check",
      connectString: "127.0.0.1:1/guard_check",
      connectTimeout: 5,
    });
    await conexao.close();
  } catch (err) {
    if (err instanceof Error && err.message.includes(MARCA)) return;
  }
  throw new Error(`${MARCA} is not active in this driver; no connection was opened`);
}

let prova: Promise<void> | null = null;

/** Rejects unless the driver's sockets go through the guard. Proven once per process. */
export function exigirGuardaNoDriver(): Promise<void> {
  prova ??= provarGuarda().catch((err: unknown) => {
    prova = null; // a failed check is repeated, never remembered as passed
    throw err;
  });
  return prova;
}
