/** Limits shared by the public receivers of store platforms (Yampi, Loja Integrada). */
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail } from "@/lib/api/wrappers";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";

/** A large order with every relation expanded stays in the hundreds of KB. */
export const MAX_STORE_BODY_BYTES = 2 * 1024 * 1024;

/** Room for sales peaks: Yampi disables a webhook after 30 failed deliveries. */
export const STORE_REQUESTS_PER_MINUTE = 600;

/**
 * Call only for a refused delivery (unknown token or store, bad signature): the
 * IP bucket must never hold a valid store, because stores share egress IPs.
 * Returns the 429 to send, or `null`. No identifiable IP, no bucket.
 */
export async function strangerLimit(headers: Headers) {
  const ip = ipDoCliente(headers);
  if (!ip) return null;
  const { allowed } = await checkRateLimit(`store_webhook_refused_ip:${ip}`, STORE_REQUESTS_PER_MINUTE, 60);
  return allowed
    ? null
    : fail("rate_limited", "too_many_requests", 429, { headers: { "Retry-After": "60" } });
}

/**
 * The limit of one authenticated store. Past it the delivery is still stored and
 * answered 200, and the periodic replay emits it: a 429 before storing loses the order.
 */
export async function overStoreLimit(integrationId: string): Promise<boolean> {
  return !(await checkRateLimit(`store_webhook:${integrationId}`, STORE_REQUESTS_PER_MINUTE, 60)).allowed;
}

/** Refused deliveries are audited up to 10 times per company per hour. */
export async function mayAuditRefusal(organizationId: string): Promise<boolean> {
  return (await checkRateLimit(`store_webhook_refused:${organizationId}`, 10, 3600)).allowed;
}
