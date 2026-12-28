import { tituloDaTelaAutenticada } from "@/lib/i18n/titulo-da-tela-autenticada";
import { portaDosHoteis } from "./_porta";
import { ListaDeHoteis } from "./_components/ListaDeHoteis";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaAutenticada((t) => t("Hotéis"));

export default async function HoteisPage() {
  await portaDosHoteis();
  return <ListaDeHoteis />;
}
