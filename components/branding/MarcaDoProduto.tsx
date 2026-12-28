import { LOGOTIPO, SIMBOLO } from "@/lib/branding/desenho";
import { cn } from "@/lib/utils";

/**
 * The product mark is the official Arcanex monogram supplied as brand
 * reference. It is embedded as a data URI so a reseller installation never
 * serves the vendor logo from `public/`, and it switches between the burgundy
 * (light) and gold (dark) treatments.
 */

type Props = {
  readonly nome: string;
  readonly className?: string;
  /** `true` when adjacent text already names the brand. */
  readonly decorativo?: boolean;
};

const SIMBOLO_CLARO_ESCURO = "fill-[#5a1024] dark:fill-[#d4af37]";
const NOME_CLARO_ESCURO = "fill-[#2b1018] dark:fill-[#f6efe2]";
const SUFIXO_CLARO_ESCURO = "fill-[#7a2038] dark:fill-[#c9b88e]";

export const CLASSES_DE_COR = {
  simbolo: SIMBOLO_CLARO_ESCURO,
  nome: NOME_CLARO_ESCURO,
  sufixo: SUFIXO_CLARO_ESCURO,
} as const;

function acessibilidade(nome: string, decorativo: boolean) {
  return decorativo
    ? ({ "aria-hidden": true } as const)
    : ({ role: "img", "aria-label": nome } as const);
}

/** Monogram only — collapsed sidebar, avatar and tight corners. */
export function SimboloDoProduto({ nome, className, decorativo = false }: Props) {
  return (
    <svg
      viewBox={SIMBOLO.viewBox}
      className={cn("shrink-0", className)}
      {...acessibilidade(nome, decorativo)}
    >
      <image
        href={SIMBOLO.claro}
        x="0"
        y="0"
        width={SIMBOLO.largura}
        height={SIMBOLO.altura}
        className="dark:hidden"
      />
      <image
        href={SIMBOLO.escuro}
        x="0"
        y="0"
        width={SIMBOLO.largura}
        height={SIMBOLO.altura}
        className="hidden dark:block"
      />
    </svg>
  );
}

/** Monogram + "ARCANEX CRM" — for the open sidebar and entry facade. */
export function LogotipoDoProduto({ nome, className, decorativo = false }: Props) {
  const base = nome.replace(/\s+CRM$/i, "").trim();
  const suffix = /CRM$/i.test(nome) ? "CRM" : "";
  return (
    <svg
      viewBox={LOGOTIPO.viewBox}
      className={cn("shrink-0", className)}
      {...acessibilidade(nome, decorativo)}
    >
      <image
        href={SIMBOLO.claro}
        x="0"
        y="42"
        width="236"
        height="134"
        className="dark:hidden"
      />
      <image
        href={SIMBOLO.escuro}
        x="0"
        y="42"
        width="236"
        height="134"
        className="hidden dark:block"
      />
      <text
        x="274"
        y="142"
        className={NOME_CLARO_ESCURO}
        fontFamily="Atkinson Hyperlegible, ui-sans-serif, sans-serif"
        fontSize="92"
        fontWeight="700"
        letterSpacing="3"
      >
        {base.toUpperCase()}
      </text>
      {suffix ? (
        <text
          x="280"
          y="210"
          className={SUFIXO_CLARO_ESCURO}
          fontFamily="IBM Plex Mono, ui-monospace, monospace"
          fontSize="38"
          fontWeight="500"
          letterSpacing="14"
        >
          {suffix}
        </text>
      ) : null}
    </svg>
  );
}
