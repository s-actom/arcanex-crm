/**
 * The ways a proven number may be written in the customer column of an external
 * table. The administrator may declare the country of the numbers of that column;
 * only then are numbers without the country code compared.
 */
import { phoneLookupVariants } from "@/lib/channels/phone-variants";

/** ISO-2, calling code, and whether national numbers are dialled with a leading `0`. */
const PAISES = {
  AO: ["244", false],
  AR: ["54", true],
  AT: ["43", true],
  BE: ["32", true],
  BR: ["55", true],
  CA: ["1", false],
  CH: ["41", true],
  CL: ["56", false],
  CN: ["86", true],
  CO: ["57", false],
  CV: ["238", false],
  DE: ["49", true],
  ES: ["34", false],
  FR: ["33", true],
  GB: ["44", true],
  IE: ["353", true],
  IN: ["91", true],
  IT: ["39", false],
  LU: ["352", false],
  MX: ["52", false],
  MZ: ["258", false],
  NL: ["31", true],
  PE: ["51", true],
  PT: ["351", false],
  PY: ["595", true],
  TR: ["90", true],
  US: ["1", false],
  UY: ["598", true],
  ZA: ["27", true],
} as const satisfies Record<string, readonly [codigo: string, troncoZero: boolean]>;

export type PaisDosNumeros = keyof typeof PAISES;
export const PAISES_DOS_NUMEROS = Object.keys(PAISES) as [PaisDosNumeros, ...PaisDosNumeros[]];

/**
 * `comprovado` is E.164 with `+`. A declared country outside the table counts as another country.
 *
 * `tipoDaColuna` is the catalog type. Engines read `+digits` as the digits when the column is
 * not text, so there the `+` form goes only when the digits alone are allowed too. The result
 * may then be empty.
 */
export function formasDoNumeroNaColuna(
  comprovado: string,
  pais: string | null | undefined,
  tipoDaColuna = "text",
): string[] {
  const declarado = pais ? PAISES[pais as PaisDosNumeros] : undefined;
  const formas = new Set<string>();
  for (const variante of phoneLookupVariants(comprovado)) {
    const digitos = variante.slice(1);
    formas.add(variante);
    if (!pais) {
      if (digitos.length >= 12) formas.add(digitos);
    } else if (declarado && digitos.startsWith(declarado[0])) {
      const [codigo, troncoZero] = declarado;
      const nacional = digitos.slice(codigo.length);
      formas.add(digitos);
      formas.add(nacional);
      if (troncoZero) formas.add(`0${nacional}`);
    }
  }
  const todas = [...formas];
  if (/char|text|clob/i.test(tipoDaColuna)) return todas;
  // Single precision rounds phone numbers, so two customers can hold the same value.
  if (/^(real|float4?|binary_float)\b/i.test(tipoDaColuna)) return [];
  // PostgreSQL refuses the whole query when one value does not fit its `integer`.
  const maximo = /^integer$/i.test(tipoDaColuna) ? 2_147_483_647 : Infinity;
  return todas.filter(
    (forma) => (!forma.startsWith("+") || formas.has(forma.slice(1))) && Number(forma) <= maximo,
  );
}
