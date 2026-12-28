import { tituloDaTelaAutenticada } from "@/lib/i18n/titulo-da-tela-autenticada";
import { ColdCall } from "./_client";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaAutenticada((t) => t("Cold Call"));

export default function ColdCallPage() {
  return <ColdCall />;
}
