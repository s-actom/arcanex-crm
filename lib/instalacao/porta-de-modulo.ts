/**
 * The refusal of a module door.
 *
 * The module readers fail closed: a read that did not come back looks like "off",
 * which is right for a menu and wrong for a door — it told people a module did not
 * exist while the database was down (OUT-05). Only a refusal pays for these reads.
 */
import { randomUUID } from "node:crypto";

import { notFound } from "next/navigation";
import type { NextResponse } from "next/server";

import { fail, type ApiError } from "@/lib/api/wrappers";
import { estadoDoModulo } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

/** `organizationId` also checks the company's own reads (`settings`, exceptions). */
export async function moduloIlegivel(organizationId?: string | null): Promise<boolean> {
  try {
    const admin = createAdminClient();
    const reads = await Promise.all([
      // Any module name: it reads both installation sources.
      estadoDoModulo(admin, "studio").then((state) => ({ error: state === "erro" })),
      ...(organizationId
        ? [
            admin.from("organizations").select("id").eq("id", organizationId),
            admin.from("organization_modules").select("modulo").eq("organization_id", organizationId),
          ]
        : []),
    ]);
    return reads.some((r) => Boolean(r.error));
  } catch {
    return true;
  }
}

/** API doors: `refusal` when the module really is off, 503 when that cannot be known. */
export async function recusaDeModulo<R>(
  requestId: string | undefined,
  refusal: R,
  organizationId?: string | null,
): Promise<R | NextResponse<ApiError>> {
  if (!(await moduloIlegivel(organizationId))) return refusal;
  return fail("service_unavailable", "Serviço indisponível. Tente de novo em instantes.", 503, {
    requestId: requestId ?? randomUUID(),
  });
}

/** Pages and actions: throws into the error boundary when the state cannot be read. */
export async function garantirLeituraDoModulo(organizationId?: string | null): Promise<void> {
  if (await moduloIlegivel(organizationId)) throw new Error("module state could not be read");
}

export async function telaSemModulo(organizationId?: string | null): Promise<never> {
  await garantirLeituraDoModulo(organizationId);
  notFound();
}
