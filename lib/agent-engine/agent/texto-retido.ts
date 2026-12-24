/**
 * What a handover still says of a message that was held back.
 *
 * The answer in it is never thrown away. What cannot leave once the AI is gone is cut, sentence by
 * sentence: a question (nobody would read the reply), a person given as already told or with a time
 * (the notice says it without either), a return that nobody will make, and what was already read.
 */
import { detectHumanPromise, pessoaDadaComoTratada } from '../guardrails/human-promise';
import { normal } from '../guardrails/promessas-do-texto';
import { detectarPromessaDeRetornoDoAssistente } from '../guardrails/retorno-do-assistente';

const SEPARA = /(?<=[.!?…][^\p{L}\p{N}\s]*\s+)(?=\S)|(?<=[。！？；])|(?<=\n)/u;
/** "1." and "Sr." start what follows. */
const ABERTA = /(?:^\s*\d+[.)]|(?:^|\P{L})(?:sr|sra|srta|dr|dra|mr|mrs|ms|prof|eng|av|exmo|exma|mme)\.)\s*$/iu;

/** Each with the space after it: what is left keeps its paragraphs. */
export function frasesDe(texto: string): string[] {
  const frases: string[] = [];
  for (const parte of texto.split(SEPARA)) {
    const anterior = frases.at(-1);
    if (anterior !== undefined && (ABERTA.test(anterior) || !/[\p{L}\p{N}]/u.test(parte))) frases[frases.length - 1] = anterior + parte;
    else frases.push(parte);
  }
  return frases.filter((f) => /[\p{L}\p{N}]/u.test(f));
}

/** Words only, with the decimals whole. */
const nua = (s: string): string =>
  ` ${normal(s).replace(/((?<=\p{N})[.,:](?=\p{N}))|[^\p{L}\p{N}]+/gu, (_m, decimal?: string) => decimal ?? ' ').trim()} `;
const jaDita = (frase: string, em: readonly string[]): boolean => em.some((t) => nua(t).includes(nua(frase)));

const PERGUNTA = /[?？][^\p{L}\p{N}]*$/u;
/** Asks for a yes to what was just said. It needs no comma. */
const CONFIRMA =
  /(?:[,，]?\s+(?:ok|okay|okey|certo|combinado|ta(?: bom)?|tá(?: bom)?|tudo bem|pode ser|sim|né|right|all right|vale|de acuerdo|d'accord|ça va|tamam mı|olur mu)|[,，]?\s*(?:好吗|可以吗|行吗|好不好|对吗|是吗))$/iu;
/** Opens a question: up to the mark, nothing in it is told. */
const PERGUNTA_OU_PEDE =
  /^(?:(?:e|mas|ou|entao|and|but|or|so|y|pero|o|et|mais|ve|ama) )?(?:quer(?:es|em|ia|ias)?|gostari\w+|prefer\w*|desej\w+|autoriza\w*|pretende\w*|posso|podemos|pode[sm]?|podia\w*|consegue\w*|qua(?:l|is|ntos?|ntas?)|quem|onde|sabia\w*|would|do|does|did|can|could|shall|should|may|is|are|have you|what|which|where|who|how|why|quier\w+|puedo|puedes?|desea\w*|te gustaria|le gustaria|cual\w*|cuant\w+|donde|quien\w*|sabias?|voulez|veux|souhait\w+|puis|peux|pouvez|est ce|avez|quel\w*|combien|comment|pourquoi|hangi|nasil|kac|ister\w*)\b|^(?:请问|您?(?:需要|想|要不要)|我?可以)/u;
/** Depends on what comes after it. */
const DEPENDE =
  /^(?:se|para|quando|como|caso|antes|depois|enquanto|if|for|when|while|before|after|as|since|si|cuando|mientras|despues|pour|quand|pendant|avant|apres|comme|eger)\b|^(?:如果|若|关于|对于)/u;

/** The start of a sentence, kept without its end, still tells the customer something. */
function diz(inicio: string): boolean {
  const oracoes = inicio.split(/[,;:]\s|[，；：]/).map((o) => normal(o).replace(/^[^\p{L}\p{N}]+/u, ''));
  if (PERGUNTA_OU_PEDE.test(oracoes[0] ?? '') || oracoes.every((o) => DEPENDE.test(o) || PERGUNTA_OU_PEDE.test(o))) return false;
  return /\p{N}/u.test(inicio) || (inicio.match(/\p{Script=Han}|[\p{L}'’]+/gu) ?? []).length >= 3;
}

const JUNTA = /,?\s+(?:e|mas|and|but|y|pero|et|mais|ve|ama)\s+|[,;:]\s+|[，；：]|\s-\s|\s*[—–]\s*/giu;
/** Ends what is kept as a sentence of its own, with the space that followed the whole one. */
const fechar = (dito: string, frase: string): string =>
  dito + (/\p{Script=Han}/u.test(dito) ? '。' : '.') + frase.slice(frase.trimEnd().length);
/** The longest start of the sentence that says something and that `recusa` does not refuse; or nothing. */
function inicioDe(frase: string, recusa: (inicio: string) => boolean = () => false): string {
  for (const m of [...frase.matchAll(JUNTA)].reverse()) {
    const inicio = frase.slice(0, m.index).trimEnd();
    if (diz(inicio) && !recusa(inicio)) return fechar(inicio, frase);
  }
  return '';
}

/** What a question tells besides asking: "it costs 100 euros, ok?" */
function semPergunta(frase: string): string {
  if (!PERGUNTA.test(frase)) return frase;
  const corpo = frase.replace(PERGUNTA, '');
  const dito = corpo.replace(CONFIRMA, '');
  return dito !== corpo && diz(dito) ? fechar(dito, frase) : inicioDe(frase);
}

// ---- a person, told as done or with a time ---------------------------------------------------------

const FEITO = new RegExp(
  [
    String.raw`\bja (?!(?:vou|vamos|te|lhe|vi|li|conferi|(?:procur|verifiqu|consult|pesquis|busqu|olh|ach|localiz|revis)ei)\b)`,
    String.raw`\b(?:pass|encaminh|avis|cham|fal|repass|envi|mand|pedi|notifiqu|comuniqu|transf[ei]r|coloqu|deix)(?:ei|i|amos)\b`,
    String.raw`\bpedi\b|\bacab\w+ de\b|\b(?:foi|foram|esta|estao) \w*(?:ad|id)[oa]s?\b`,
    String.raw`\b(?:i've|i have|we've|we have|already|has been|have been|was|were|passed|forwarded|notified|informed|alerted|asked|told|spoke|sent|escalated|transferred|flagged)\b`,
    String.raw`\b(?:he \w+(?:ado|ido|cho)|hemos|ha sido|fue|ya|acabo de|pase|avise|hable|envie|notifique)\b(?! (?:voy|vamos)\b)`,
    String.raw`\b(?:j'ai|nous avons|a ete|est (?:transmise?|informee?|prevenue?)|deja|viens de|venons de)\b`,
    String.raw`\b(?:zaten|\w+(?:[dt][iu][mk]|ildi|indi))\b`,
    '已|过了|了[。！]?$',
  ].join('|'),
  'u',
);
const QUANTO = String.raw`(?:\d+|uma?|dois|duas|tres|cinco|dez|quinze|trinta|algu(?:ns|mas)|pouc[oa]s|an?|one|two|five|ten|few|una?|dos|cinco|diez|unos|quelques|deux|dix|bir|iki|birkac)`;
const PRAZO = new RegExp(
  String.raw`\b${QUANTO} (?:min\w*|horas?|h|dias?|segundos?|instantes?|semanas?|hours?|days?|weeks?|seconds?|heures?|jours?|semaines?|dakika\w*|saat\w*|gun\w*)\b` +
    String.raw`|\b\d+ ?(?:min|h)\b|\b(?:hoje|amanha|ja ja|em breve|em instantes|imediatamente|logo|today|tomorrow|tonight|shortly|soon|right away|immediately|hoy|manana|en breve|enseguida|pronto|aujourd'hui|demain|bientot|tout de suite|bugun|yarin|birazdan|hemen)\b` +
    '|(?:[0-9]+|几|一|两|半)个?(?:分钟|小时|天)|今天|明天|马上|稍后|很快|尽快',
  'u',
);
/** They, or we, come back to the customer. */
const VOLTA = new RegExp(
  [
    String.raw`\b(?:te|lhe|voce|vc) (?:lig|retorn|respond|escrev|cham|contat|contact|atend)\w*|\b(?:lig|retorn|respond|escrev|contat|contact|fal|volt)\w* (?:te|lhe|consigo|contigo|com voce|para voce|a falar)\b|\bentra\w* em conta[ct]?to\b`,
    String.raw`\b(?:call|contact|reply to|answer|write to|get back to|reach|respond to) you\b|\bbe in touch\b|\byou(?:'ll| will) (?:hear|be contacted|be called)\b`,
    String.raw`\b(?:te|le) (?:llam|respond|escrib|contact)\w*|\bse pond\w+ en contacto\b`,
    String.raw`\b(?:vous|te) (?:appel|rappel|repond|contact|recontact|ecri)\w*`,
    String.raw`\b(?:size|sizi) \w*(?:arayacak|donecek|yazacak|ulasacak)`,
    '回复您|联系您|答复您|打电话',
  ].join('|'),
  'u',
);

const anuncia = (frase: string, nomes?: readonly string[]): boolean => detectHumanPromise(frase, nomes);
/** Not true, or not ours to say: the notice says that a person comes, without a time and without "done". */
function naoSai(frase: string, nomes?: readonly string[]): boolean {
  const f = normal(frase);
  return (
    (FEITO.test(f) && anuncia(frase, nomes)) ||
    (PRAZO.test(f) && (VOLTA.test(f) || anuncia(frase, nomes))) ||
    pessoaDadaComoTratada(frase, nomes) ||
    detectarPromessaDeRetornoDoAssistente(frase, true)
  );
}
const semAnuncio = (frase: string, nomes?: readonly string[]): string =>
  inicioDe(frase, (inicio) => anuncia(inicio, nomes) || naoSai(inicio, nomes) || FEITO.test(normal(inicio)));

/** A held text gives way only to one that already contains it. The person who comes is told once. */
export function juntar(antigo: string, novo: string, nomes?: readonly string[]): string {
  const jaAnuncia = frasesDe(novo).some((f) => anuncia(f, nomes));
  const falta = frasesDe(antigo)
    .map((f) => (jaAnuncia && anuncia(f, nomes) ? semAnuncio(f, nomes) : f))
    .filter((f) => f !== '' && !jaDita(f, [novo]))
    .join('')
    .trim();
  return falta === '' ? novo : `${falta}\n\n${novo}`;
}

/** A text for the customer from which only the questions are taken. */
export const semPerguntas = (texto: string): string => frasesDe(texto).map(semPergunta).join('').trim();

/** What the handover sends of a held text, and whether that already says that a person comes. */
export function oQueSai(
  texto: string,
  opcoes: { lidos?: readonly string[]; jaAnunciou?: boolean; nomes?: readonly string[] | undefined } = {},
): { texto: string; anuncia: boolean } {
  const { lidos = [], jaAnunciou = false, nomes } = opcoes;
  const ficam = frasesDe(texto)
    .map(semPergunta)
    .map((f) => (f !== '' && (naoSai(f, nomes) || (jaAnunciou && anuncia(f, nomes))) ? semAnuncio(f, nomes) : f))
    .filter((f) => f !== '' && !jaDita(f, lidos));
  return { texto: ficam.join('').trim(), anuncia: ficam.some((f) => anuncia(f, nomes)) };
}
