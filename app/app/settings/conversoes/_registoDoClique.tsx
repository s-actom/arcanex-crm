"use client";

/** Recording the IP and browser of ad-link clicks — off by default, saved on click. */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { definirRegistoDoClique } from "@/app/actions/settings/definirRegistoDoClique";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

export function RegistoDoClique({ ligado, idioma }: { ligado: boolean; idioma: Idioma }) {
  const t = (texto: string) => traduzir(texto, idioma);
  const router = useRouter();
  const [valor, setValor] = useState(ligado);
  const [isPending, startTransition] = useTransition();

  function mudar(novo: boolean) {
    setValor(novo);
    startTransition(async () => {
      const r = await definirRegistoDoClique(novo);
      if (r.ok) {
        toast.success(t("Conexão salva."));
        router.refresh();
        return;
      }
      setValor(!novo);
      toast.error(t("Não consegui salvar agora."));
    });
  }

  return (
    <Card className="p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <Label htmlFor="record_click_identity">{t("Guardar IP e navegador do clique no anúncio")}</Label>
          <p className="max-w-2xl text-xs text-muted-foreground">
            {t(
              "Vem desligado. Ligado, o link de anúncio da Meta guarda o IP e o navegador de quem clica, para casar a venda com o anúncio. São dados pessoais: ligue só se a sua política de privacidade cobre esse uso. O pedido de apagamento do contato os remove.",
            )}
          </p>
        </div>
        <Switch id="record_click_identity" checked={valor} disabled={isPending} onCheckedChange={mudar} />
      </div>
    </Card>
  );
}
