import { tituloDaTelaAutenticada } from "@/lib/i18n/titulo-da-tela-autenticada";
import { PlanosDeTarefa } from "./_client";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaAutenticada((t) => t("Planos de tarefa"));

export default function PaginaDePlanosDeTarefa() {
  return <PlanosDeTarefa />;
}
