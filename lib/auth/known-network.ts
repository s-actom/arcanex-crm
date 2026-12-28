/**
 * Networks an account has already completed a sign-in from (9843). The login and
 * reset limits let them through while strangers share one ceiling.
 *
 * A network is one IPv4 address or one IPv6 /64. Only its HMAC is stored: the
 * IPv4 space is small enough to try every address against a plain hash.
 */
import { createHmac } from "node:crypto";

import { networkOf } from "@/lib/http/network-of";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

function hashOf(email: string, ip: string): string {
  return createHmac("sha256", env.SUPABASE_SERVICE_ROLE_KEY)
    .update(`${networkOf(ip)}\n${email.trim().toLowerCase()}`)
    .digest("hex");
}

/** A failure here must not break the sign-in: the caller goes on as a stranger. */
async function attempt<T>(what: string, run: () => PromiseLike<{ data: T; error: { message: string } | null }>) {
  try {
    const { data, error } = await run();
    if (error) throw new Error(error.message);
    return data;
  } catch (e) {
    logger.error(what, { message: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

export async function isKnownNetwork(email: string, ip: string): Promise<boolean> {
  const known = await attempt("known network was not read", () =>
    createAdminClient().rpc("fn_network_is_known", { p_email: email.trim(), p_hash: hashOf(email, ip) }),
  );
  return known === true;
}

/**
 * Before the password goes to the sign-in service: it holds an account after too many wrong
 * passwords, whoever typed them (9791). The database lets the owner's known network past for ten
 * seconds (9854); any other network changes nothing.
 */
export async function letKnownNetworkIn(email: string, ip: string | null): Promise<void> {
  if (ip === null) return;
  await attempt("known network was not let in", () =>
    createAdminClient().rpc("fn_let_known_network_in", { p_email: email.trim(), p_hash: hashOf(email, ip) }),
  );
}

/**
 * Only after a COMPLETE sign-in, second factor included, or a password the owner just changed: the
 * change forgets every network (9843), and with none known strangers could hold the account again.
 */
export async function rememberNetwork(userId: string, email: string, ip: string | null): Promise<void> {
  if (ip === null) return;
  await attempt("known network was not saved", () =>
    createAdminClient().rpc("fn_remember_network", { p_user: userId, p_hash: hashOf(email, ip) }),
  );
}

export async function forgetKnownNetworks(userId: string): Promise<void> {
  await attempt("known networks were not forgotten", () =>
    createAdminClient().from("auth_known_networks").delete().eq("user_id", userId),
  );
}
