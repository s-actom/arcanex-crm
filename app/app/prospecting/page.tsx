import { redirect } from "next/navigation";
import { tituloDaTelaAutenticada } from "@/lib/i18n/titulo-da-tela-autenticada";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ProspectingClient } from "./_client";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaAutenticada((t) => t("Prospecção"));
export default async function ProspectingPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (org?.role !== "admin") redirect("/app/inbox");
  return <ProspectingClient />;
}
