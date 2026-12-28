import { loadAuthUser } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";

/** Keep titles on the same request-cached profile and organization locale as the page. */
export async function tituloDaTelaAutenticada(titulo: (t: (texto: string) => string) => string) {
  const user = await loadAuthUser();
  if (!user) return { title: titulo((texto) => texto) };
  return { title: titulo((texto) => traduzir(texto, user.idioma)) };
}
