"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";

import { definirEscritasNovasDoAtendente } from "@/app/actions/settings/definir-modulo-da-empresa";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";

/** Off from the factory (owner decision TL17); the administrator turns the three tools on here. */
export function EscritasDoAtendente({ ativa: inicial }: { ativa: boolean }) {
  const t = useT();
  const [ativa, setAtiva] = useState(inicial);
  const [salvando, startTransition] = useTransition();

  function trocar(novo: boolean) {
    setAtiva(novo);
    startTransition(async () => {
      const resultado = await definirEscritasNovasDoAtendente({ ativa: novo });
      if (resultado.ok) toast.success(t("Configuração salva."));
      else {
        setAtiva(!novo);
        toast.error(t("Não foi possível salvar a configuração."));
      }
    });
  }

  return (
    <div className="mx-auto max-w-3xl px-6 pb-6">
      <Card className="flex flex-wrap items-center justify-between gap-4 p-6">
        <div className="space-y-1">
          <label htmlFor="escritas-do-atendente" className="block font-medium">
            {t("Ferramentas novas do atendente")}
          </label>
          <p className="text-sm text-text-muted">
            {t(
              "Cadastrar cliente, vincular outra pessoa ao negócio e enviar arquivo para a conversa. Desligadas, nem a IA nem uma integração as usa.",
            )}
          </p>
        </div>
        <Switch id="escritas-do-atendente" checked={ativa} disabled={salvando} onCheckedChange={trocar} />
      </Card>
    </div>
  );
}
