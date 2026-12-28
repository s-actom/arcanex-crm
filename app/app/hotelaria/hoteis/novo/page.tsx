import { tituloDaTelaAutenticada } from "@/lib/i18n/titulo-da-tela-autenticada";
import { portaDosHoteis } from "../_porta";
import { NovoHotel } from "../_components/NovoHotel";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaAutenticada((t) => t("Cadastrar hotel"));

export default async function NovoHotelPage() {
  await portaDosHoteis();
  return <NovoHotel />;
}
