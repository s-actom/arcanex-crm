/**
 * A AMOSTRA capturada de uma propriedade (`hotelaria_propriedades.amostra`) é a
 * entrega crua que o PMS mandou enquanto o administrador montava o tradutor.
 * Pode trazer um hóspede. A anonimização a apaga (`fn_hotelaria_redigir_titular`,
 * migration 9636); o que se apaga a pedido do titular se entrega a pedido dele
 * (Art. 18 II, cerca `tests/unit/lgpd-exporta-o-que-redige.test.ts`).
 *
 * Mas a amostra é da ORGANIZAÇÃO, não do titular: entregar todas seria mandar a
 * ele o dado de outro hóspede. Então ela só entra na cópia quando o próprio
 * titular aparece nela: o e-mail dele inteiro, ou um número que é o
 * telefone dele (com ou sem DDI, com ou sem o nono dígito).
 */
import { phoneLookupVariants } from "@/lib/channels/phone-variants";
import { lerCaminho } from "@/lib/hotelaria/mapeamento";

export interface IdentificacaoDoTitular {
  emails: readonly string[];
  telefones: readonly string[];
}

/** Menor número que ainda identifica alguém. */
const MINIMO_DE_DIGITOS = 8;
/** Country codes a number may be written without (same list as `fn_lgpd_cita`). */
const INDICATIVOS = /^(?:351|244|258|238|591|593|595|598|55|34|39|44|52|57|54|56|51|58|90|86|33|49|1)/;

/** Um número escrito como telefone: dígitos com espaço, ponto, hífen e parênteses no meio. */
const NUMERO_NO_TEXTO = /\d[\d\s().-]*\d/g;

/** A whole address, the characters that belong to it included (`fn_lgpd_corpo_cita` reads the same way). */
const EMAIL_NO_TEXTO = /[\p{L}\p{N}._%+'-]+@[\p{L}\p{N}.-]+/gu;

function digitos(valor: string): string {
  return valor.replace(/\D/g, "");
}

function folhas(valor: unknown, saida: string[], profundidade = 0): void {
  if (profundidade > 32) return;
  if (typeof valor === "string") saida.push(valor);
  else if (typeof valor === "number" && Number.isFinite(valor)) saida.push(String(valor));
  else if (Array.isArray(valor)) for (const v of valor) folhas(v, saida, profundidade + 1);
  else if (valor !== null && typeof valor === "object") {
    for (const v of Object.values(valor as Record<string, unknown>)) folhas(v, saida, profundidade + 1);
  }
}

export function amostraMencionaTitular(amostra: unknown, titular: IdentificacaoDoTitular): boolean {
  const emails = titular.emails.map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@"));
  const telefones = [
    ...new Set(titular.telefones.flatMap((t) => phoneLookupVariants(t)).map(digitos)),
  ].filter((t) => t.length >= MINIMO_DE_DIGITOS);
  if (emails.length === 0 && telefones.length === 0) return false;
  // Without the country code a number only counts when no "+" says it is from another country. "0" is the trunk prefix.
  const nacionais = telefones
    .filter((t) => INDICATIVOS.test(t))
    .map((t) => t.replace(INDICATIVOS, ""))
    .filter((t) => t.length >= MINIMO_DE_DIGITOS)
    .flatMap((t) => [t, `0${t}`]);

  const valores: string[] = [];
  folhas(amostra, valores);
  return valores.some((bruto) => {
    const texto = bruto.toLowerCase();
    // Quotes and the sentence's full stop around an address are not part of it.
    if ((texto.match(EMAIL_NO_TEXTO) ?? []).some((a) => emails.includes(a.replace(/^['_-]+|[._-]+$/g, "")))) return true;
    // Cada número do texto por si: somar todos os dígitos do campo perdia o
    // telefone numa observação ("reserva 4471: ligar para (31) 9…").
    return [...bruto.matchAll(NUMERO_NO_TEXTO)].some((achado) => {
      const d = digitos(achado[0]);
      if (d.length < MINIMO_DE_DIGITOS) return false;
      return telefones.includes(d) || telefones.includes(d.replace(/^00/, "")) || (bruto[achado.index - 1] !== "+" && nacionais.includes(d));
    });
  });
}

/**
 * Só o pedaço da amostra que é do titular. Uma entrega do PMS pode trazer
 * várias reservas, de vários hóspedes: entregar a amostra inteira mandaria a
 * ele o dado dos outros (aviso 2 do veredito da T1).
 *
 * The same reduction applies at every level: a collection that mentions him keeps only the elements that mention
 * him, and inside each of them again. A branch that does not mention him stays only when it cannot be somebody
 * else's: outside his record, no list, no records and no person field; inside it, no person field. What is dropped
 * for doubt sets `omitido`, and the file says the hotel data needs a look by hand.
 *
 * - Com o tradutor já dizendo onde está a lista (`mapeamento.lista`), saem só
 *   as reservas da lista que o mencionam.
 *
 * `null` quando ele não aparece.
 */
export function trechoDaAmostraDoTitular(
  amostra: unknown,
  titular: IdentificacaoDoTitular,
  lista?: string,
  omitido?: { algum: boolean },
): unknown {
  if (!amostraMencionaTitular(amostra, titular)) return null;
  const menciona = (v: unknown) => amostraMencionaTitular(v, titular);

  const podar = (valor: unknown, dentro: boolean, profundidade: number): unknown => {
    if (profundidade > 32) return null;
    if (Array.isArray(valor)) return valor.filter(menciona).map((v) => podar(v, true, profundidade + 1));
    if (!ehObjeto(valor)) return valor;
    const saida: Record<string, unknown> = {};
    // Keys of the objects that mention him: a neighbour sharing one is another record of the same kind.
    // `id` and `name` are on every booking, room and hotel: they say nothing.
    const formas = new Set(
      Object.values(valor)
        .filter((v) => ehObjeto(v) && menciona(v))
        .flatMap((v) => Object.keys(v as object))
        .filter((k) => !CHAVE_GENERICA.test(k)),
    );
    for (const [chave, v] of Object.entries(valor)) {
      if (typeof v === "string" && v.includes("@") && !menciona(v)) {
        // A loose field with somebody else's address (`guest2_email`, a note).
        if (omitido) omitido.algum = true;
      } else if (v === null || typeof v !== "object") saida[chave] = v;
      else if (menciona(v)) saida[chave] = podar(v, dentro || /\d/.test(chave), profundidade + 1);
      else if (
        !temPessoa({ [chave]: v }, 0) &&
        (dentro ||
          (ehObjeto(v) && !/\d/.test(chave) && !Object.keys(v).some((k) => formas.has(k)) && !temColecao(v, 0)))
      ) {
        saida[chave] = v;
      } else if (omitido) omitido.algum = true;
    }
    return saida;
  };

  if (lista !== undefined) {
    const itens = lerCaminho(amostra, lista);
    if (Array.isArray(itens)) return podar(itens, false, 0);
  }
  return podar(amostra, false, 0);
}

const CHAVE_GENERICA = /^(id|name|nome)$/i;
/** A field that names or reaches a person. `name` alone does not: rooms, rates and hotels have one. */
const CHAVE_DE_PESSOA = /guest|h[oó]spede|customer|client|pax|companion|acompanhante|mail|phone|telefone|document|cpf|passport|full_?name|first_?name|last_?name|surname|mobile|celular|whatsapp|contact|booker/i;

function temPessoa(valor: unknown, profundidade: number): boolean {
  if (profundidade > 32) return true;
  if (typeof valor === "string") return valor.includes("@");
  if (valor === null || typeof valor !== "object") return false;
  return Object.entries(valor).some(
    ([k, v]) => (!Array.isArray(valor) && CHAVE_DE_PESSOA.test(k)) || temPessoa(v, profundidade + 1),
  );
}
const ehObjeto = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** A list, or records in an object: keys with a number, or two objects of the same shape. */
function temColecao(valor: unknown, profundidade: number): boolean {
  if (profundidade > 32) return true;
  if (Array.isArray(valor)) return true;
  if (!ehObjeto(valor)) return false;
  const objetos = Object.entries(valor).filter(([, v]) => ehObjeto(v));
  const chaves = objetos.flatMap(([, v]) => Object.keys(v as object));
  if (objetos.some(([k]) => /\d/.test(k)) || new Set(chaves).size < chaves.length) return true;
  return Object.values(valor).some((v) => temColecao(v, profundidade + 1));
}
