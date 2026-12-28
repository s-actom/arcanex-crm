import { tituloDaTelaAutenticada } from "@/lib/i18n/titulo-da-tela-autenticada";
import { telaSemModulo } from "@/lib/instalacao/porta-de-modulo";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { hotelariaLigada } from "@/lib/hotelaria/modulo";
import { painelDoDia, type PainelDoDia } from "@/lib/hotelaria/painel";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

import { PainelDoDiaNaTela } from "./_components/PainelDoDiaNaTela";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaAutenticada((t) => t("Hotelaria"));

/**
 * /app/hotelaria — o painel do dia (T7 do módulo opcional Hotelaria).
 *
 * Quem atende (a partir de `agent`) vê quem chega, quem está e quem sai em cada
 * hotel. A hotelaria desligada na instalação ou na empresa responde 404, a
 * mesma resposta da API. A organização é a da sessão; o painel lê com service
 * role e filtra `organization_id` em toda consulta (`painelDoDia`), que tira as
 * reservas que a sessão de um vendedor restrito não vê.
 */
export default async function PainelDaHotelariaPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (ROLE_RANK[org.role] < ROLE_RANK.agent) redirect("/403");
  const admin = createAdminClient();
  if (!(await hotelariaLigada(admin, org.orgId))) await telaSemModulo(org.orgId);

  let painel: PainelDoDia | null = null;
  try {
    painel = await painelDoDia(admin, org.orgId, new Date(), { organizationId: org.orgId, role: org.role });
  } catch (err) {
    logger.error("[hotelaria.painel] leitura do painel do dia falhou", {
      organization_id: org.orgId,
      erro: err instanceof Error ? err.message : String(err),
    });
  }

  return <PainelDoDiaNaTela painel={painel} podeConfigurar={ROLE_RANK[org.role] >= ROLE_RANK.manager} />;
}
