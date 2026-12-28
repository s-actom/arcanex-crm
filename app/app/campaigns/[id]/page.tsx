import { tituloDaTelaAutenticada } from "@/lib/i18n/titulo-da-tela-autenticada";
import { DetalheDaCampanha } from "./_client";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaAutenticada((t) => t("Campanha"));

export default async function CampanhaPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <DetalheDaCampanha id={id} />;
}
