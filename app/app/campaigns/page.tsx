import { tituloDaTelaAutenticada } from "@/lib/i18n/titulo-da-tela-autenticada";
import { ListaDeCampanhas } from "./_client";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaAutenticada((t) => t("Campanhas"));

export default function CampanhasPage() {
  // Auth e organização já vêm garantidas pelo layout de /app; a lista carrega
  // pela API, que confere o papel `manager` por conta própria.
  return <ListaDeCampanhas />;
}
