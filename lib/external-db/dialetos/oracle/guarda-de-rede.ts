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
 */
// @ts-expect-error -- internal module of the pinned driver, ships no types
import NTTCP from "oracledb/lib/thin/sqlnet/ntTcp.js";

import { validarHostDeBanco } from "../../guardas";

interface EnderecoDoDriver {
  host: string;
  httpsProxy?: string;
}

type NtConnect = (this: { atts: { httpsProxy?: string } }, endereco: EnderecoDoDriver) => Promise<void>;

const INSTALADA = Symbol.for("arcanex.oracle.network-guard");

function instalarGuardaDeRede(): void {
  const prototipo = (NTTCP as { prototype?: { ntConnect?: NtConnect & { [INSTALADA]?: true } } }).prototype;
  const original = prototipo?.ntConnect;
  // Fail closed: without the hook point no Oracle connection may be opened.
  if (!prototipo || typeof original !== "function") {
    throw new Error("Oracle network guard could not be installed: unsupported oracledb version");
  }
  if (original[INSTALADA]) return;

  const protegido: NtConnect = async function (endereco) {
    // A proxy would resolve the destination out of our reach. We never configure
    // one, so it can only come from what the server sent.
    if (endereco.httpsProxy || this.atts.httpsProxy) {
      throw new Error("Oracle network guard: HTTPS proxy is not allowed");
    }
    const alvo = await validarHostDeBanco(endereco.host);
    const ip = alvo.ok ? alvo.enderecos[0] : undefined;
    if (ip === undefined) {
      throw new Error(`Oracle network guard: destination refused (${alvo.ok ? "dns_vazio" : alvo.motivo})`);
    }
    await original.call(this, { ...endereco, host: ip });
  };
  prototipo.ntConnect = Object.assign(protegido, { [INSTALADA]: true as const });
}

instalarGuardaDeRede();
