/**
 * The gate of the honorários routes, with two different refusals:
 *
 *   - the installation does not have the module: 409 `module_not_installed`, with
 *     the text that says who installs it and where (the screen shows it);
 *   - the module is installed and THIS company turned it off (#5178): 404.
 */
import type { NextResponse } from "next/server";

import { fail, type ApiError } from "@/lib/api/wrappers";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { moduloDaEmpresaLigado } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";

export const MODULO_NAO_INSTALADO =
  "O módulo de honorários não está instalado nesta instalação. Peça ao administrador para " +
  "instalar em Configurações da instalação › Módulos.";

/** `null` = the company can use the module. */
export async function seHonorariosIndisponiveis(
  organizationId: string,
  requestId: string,
): Promise<NextResponse<ApiError> | null> {
  const admin = createAdminClient();
  if (await moduloDaEmpresaLigado(admin, organizationId, "honorarios")) return null;
  if (await moduloLigado(admin, "honorarios")) {
    return fail("not_found", "Not found.", 404, { requestId });
  }
  return fail("module_not_installed", MODULO_NAO_INSTALADO, 409, { requestId });
}
