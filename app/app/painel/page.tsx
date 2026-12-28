import { redirect } from "next/navigation";

import { tituloDaTelaAutenticada } from "@/lib/i18n/titulo-da-tela-autenticada";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { PainelDeAtendimento } from "./_components/PainelDeAtendimento";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaAutenticada((t) => t("Painel de atendimento"));

export default async function PainelPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  return <PainelDeAtendimento />;
}
