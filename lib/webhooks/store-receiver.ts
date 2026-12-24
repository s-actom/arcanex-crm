/** Limits shared by the public receivers of store platforms (Yampi, Loja Integrada). */
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";

/** A large order with every relation expanded stays in the hundreds of KB. */
export const MAX_STORE_BODY_BYTES = 2 * 1024 * 1024;

/** Room for sales peaks: Yampi disables a webhook after 30 failed deliveries. */
export const STORE_REQUESTS_PER_MINUTE = 600;

/** Refused deliveries are audited up to 10 times per company per hour. */
export async function mayAuditRefusal(organizationId: string): Promise<boolean> {
  return (await checkRateLimit(`store_webhook_refused:${organizationId}`, 10, 3600)).allowed;
}
