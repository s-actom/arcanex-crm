"use client";

import { useState, type InputHTMLAttributes } from "react";
import { toast } from "sonner";

import { useT } from "@/hooks/i18n/useT";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { lerCampoDeMoeda, valorDoCampoDeMoeda } from "@/lib/leads/campo-de-moeda";
import { exemploDeValor } from "@/lib/money";

/** Why an amount was refused, with one written the way this person's language writes it. */
export function useAvisoDeValor(): string {
  const t = useT();
  const idioma = useIdioma();
  return t("Não deu para ler este valor. Escreva assim: {exemplo}").replace("{exemplo}", exemploDeValor(idioma));
}

/**
 * Under every money field: the amount that was understood, or why it was refused.
 * Money is never read in silence, and a disabled button does not say what is wrong.
 * A `span`, because several of these fields live inside a `label`.
 */
export function LeituraDoValor({ texto, moeda }: { texto: string; moeda: string }) {
  const idioma = useIdioma();
  const aviso = useAvisoDeValor();
  if (texto.trim() === "") return null;
  const cents = lerCampoDeMoeda(texto, moeda, idioma);
  return cents === null ? (
    <span role="alert" className="block text-xs text-error-fg">
      {aviso}
    </span>
  ) : (
    <span className="block text-xs text-muted-foreground">
      = {valorDoCampoDeMoeda(cents / 100, moeda, idioma)}
    </span>
  );
}

/**
 * A money input over cents, for tables whose rows live in the parent. A text that cannot be
 * read never replaces the amount: the field goes back to the one it had.
 */
export function CampoDeValor({
  cents,
  moeda,
  aoMudar,
  ...props
}: {
  cents: number | null;
  moeda: string;
  aoMudar: (cents: number | null) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onBlur" | "type">) {
  const idioma = useIdioma();
  const aviso = useAvisoDeValor();
  const [rascunho, setRascunho] = useState<{ texto: string; antes: number | null } | null>(null);
  return (
    <>
      <input
        {...props}
        type="text"
        inputMode="decimal"
        value={rascunho?.texto ?? (cents === null ? "" : (cents / 100).toFixed(2))}
        onChange={(e) => {
          const texto = e.target.value;
          const antes = rascunho ? rascunho.antes : cents;
          setRascunho({ texto, antes });
          aoMudar(texto.trim() === "" ? null : (lerCampoDeMoeda(texto, moeda, idioma) ?? antes));
        }}
        onBlur={() => {
          if (rascunho?.texto.trim() && lerCampoDeMoeda(rascunho.texto, moeda, idioma) === null) toast.error(aviso);
          setRascunho(null);
        }}
      />
      {rascunho && <LeituraDoValor texto={rascunho.texto} moeda={moeda} />}
    </>
  );
}
