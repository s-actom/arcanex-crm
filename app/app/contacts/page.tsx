import { tituloDaTelaAutenticada } from "@/lib/i18n/titulo-da-tela-autenticada";
import { ContactsListClient } from "./_client";

export const dynamic = "force-dynamic";
export const generateMetadata = () => tituloDaTelaAutenticada((t) => t("Contatos"));

export default function ContactsPage() {
  return <ContactsListClient />;
}
