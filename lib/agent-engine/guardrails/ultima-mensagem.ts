/**
 * The last message of the AI before a person takes over: does it say, as a fact, that the conversation
 * goes to them? If not, the notice of the system follows it. In doubt it follows: told twice is better
 * than not told.
 */
import { detectHumanPromise } from './human-promise';
import { normal } from './promessas-do-texto';

const FRASES = /(?<=[.!?…;])\s+|(?<=[。！？；])|\n+/u;
const ORACOES = /[,:]\s+|[，：]|\s(?:mas|porem|but|however|pero|mais|ama|fakat)\s/u;
/** Depends on something: nothing passes yet. */
const CONDICAO =
  /(?:^|, )caso\b|\b(?:se|quando|assim que|logo que|depois(?: de| que)|if|when|whenever|once|unless|after|as soon as|si|cuando|en cuanto|despues de|quand|lorsque|des que|apres|eger|\w+[iu]nc[ae]|\w+s[ae]niz)\b|如果|若|等|后/u;
const NAO_FAZ =
  /\b(?:nao|nunca|sem|ninguem|not|never|nobody|no one|cannot|unable|no|sin|nadie|ne|pas|sans|degil|\w+n't|n'\w+|posso|podemos|pode[mr]?|poderi\w+|tentar|can|could|may|might|try|pued\w+|podri\w+|intentar\w*|peu[xt]|pouvons|pourr\w+|essayer\w*|\w+[ae]bil\w+|\w+[ae]m[iu]yor\w*)\b|不|没|无法|可以|能|尽量/u;

const PESSOA = {
  pt: '(?:alguem|(?:um|uma|o|a|os|as|nosso|nossa)?\\s*(?:membro|pessoa|colegas?|atendentes?|equip[ea]|time|gerente|responsavel|especialista|consultora?|suporte))(?:\\s+(?:d[aeo]|human[ao])\\b[^,]*)?',
  en: "(?:someone|somebody|(?:an?|the|our|my)?\\s*(?:person|human|colleagues?|team|teammate|manager|agent|specialist|representative|member of (?:our|the) team|team member))(?: (?:from|on|in|of) (?:our|the) [\\w ]+)?",
  es: '(?:alguien|(?:un|una|el|la|mi|nuestro|nuestra)?\\s*(?:persona|companer[oa]s?|agente|equipo|encargad[oa]|responsable|especialista))(?:\\s+del? [^,]*)?',
  fr: "(?:quelqu'un|(?:un|une|le|la|l'|mon|ma|notre)?\\s*(?:membre|personne|collegue|conseill(?:er|ere)|agent|equipe|responsable|specialiste))(?:\\s+(?:de|du) [^,]*)?",
  tr: '(?:ekibimiz\\w*|ekip\\w*|(?:bir )?(?:arkadas\\w*|yetkili\\w*|temsilci\\w*|calisma arkadas\\w*)|ekibimizden bir\\w*)',
  zh: '(?:同事|人工(?:客服)?|客服(?:人员)?|工作人员|专员|经理|团队)',
};

/**
 * Per language, the two ways of saying it: we pass the customer, the conversation or the case TO a
 * person; or a person takes it over. Now or next, never as something already done.
 */
const PASSA: readonly RegExp[] = [
  new RegExp(
    `\\b(?:(?:vou|vamos|estou a|estamos a)\\s+)?(?:te|lhe|o|a)?\\s*(?:passar|transferir|encaminhar|repassar|passo|transfiro|encaminho|repasso|passando|transferindo|encaminhando)(?:-(?:te|lhe|o|a|lo|la))?\\s+(?:voce|a sua conversa|a conversa|essa conversa|esta conversa|o atendimento|o seu atendimento|seu atendimento|sua conversa|o caso|o seu caso|seu caso|este caso)\\s+(?:agora\\s+)?(?:para|pra|a|ao|aos|as)\\s+${PESSOA.pt}`,
  ),
  new RegExp(
    `\\b(?:te\\s+(?:passo|transfiro|encaminho)|(?:vou|vamos)\\s+(?:te|o|a)\\s+(?:passar|transferir|encaminhar)|(?:vou|vamos)\\s+(?:passar|transferir|encaminhar)-?[ot]e?)\\s+(?:agora\\s+)?(?:para|pra|a|ao)\\s+${PESSOA.pt}`,
  ),
  new RegExp(`\\b${PESSOA.pt}\\s+(?:ja\\s+)?(?:vai|vao)\\s+(?:(?:te|lhe)\\s+responder|responder-(?:te|lhe)|falar (?:com voce|consigo)|(?:continuar|assumir|seguir com)\\s+(?:com\\s+)?(?:voce|consigo|(?:a|o|esta|este|essa|esse|sua|seu)\\b[^,]*\\b(?:conversa|atendimento|caso)))`),
  new RegExp(
    `\\b(?:i'll|i will|i'm going to|i am going to|we'll|we will|i'm|i am|we're|we are)\\s+(?:now\\s+)?(?:pass|transfer|hand|forward|passing|transferring|handing|forwarding)\\s+(?:you|this (?:conversation|chat|case)|your (?:conversation|chat|case)|the (?:conversation|chat|case))\\s+(?:over\\s+|on\\s+|now\\s+)?to\\s+${PESSOA.en}`,
  ),
  new RegExp(`\\b${PESSOA.en}\\s+(?:will|is going to)\\s+(?:(?:get back|reply|respond|write) to you|take (?:it|this|over)|continue (?:this|the|our|with)|carry on)\\b[^,]*`),
  new RegExp(
    `\\b(?:(?:voy|vamos) a\\s+)?(?:te |le |lo |la )?(?:pasar(?:te|le|lo|la)?|transferir(?:te|le|lo|la)?|derivar(?:te|le|lo|la)?|paso|transfiero|derivo)\\s+(?:(?:la|esta|tu|su) conversacion |(?:el|este|tu|su) caso )?(?:ahora )?(?:a|al|con)\\s+${PESSOA.es}`,
  ),
  new RegExp(`\\b${PESSOA.es}\\s+(?:(?:te|le) respondera|va a responder(?:te|le))\\b`),
  new RegExp(`\\b${PESSOA.es}\\s+(?:va a|continuara|seguira|asumira)\\s*(?:continuar|seguir|asumir)?\\s*(?:con\\s+)?(?:contigo|usted|(?:la|esta|tu|su|el|este)\\b[^,]*\\b(?:conversacion|caso|atencion))`),
  new RegExp(
    `\\b(?:je (?:vais )?(?:vous |te )(?:passe|transfere|transferer|passer|mets en relation|mettre en relation)|je (?:vais )?(?:transmet(?:s|tre)|transfer(?:e|er)|pass(?:e|er)) (?:la|cette|votre|ta) conversation|je (?:vais )?(?:transmet(?:s|tre)|confi(?:e|er)) (?:votre|ton) (?:dossier|cas))\\s+(?:maintenant )?(?:a|avec|au)\\s+${PESSOA.fr}`,
  ),
  new RegExp(`\\b${PESSOA.fr}\\s+(?:va\\s+)?(?:(?:vous|te) repond\\w+|reprendre|reprend|continuer|poursuivre|prendre la suite|prend la suite)\\b[^,]*`),
  new RegExp(`\\b(?:sizi|konusmayi|gorusmeyi)\\s+(?:simdi\\s+)?${PESSOA.tr}\\s+(?:aktariyorum|yonlendiriyorum|bagliyorum|aktaracagim|yonlendirecegim)`),
  new RegExp(`\\b${PESSOA.tr}\\s+(?:(?:konusmaya|gorusmeye|sizinle)\\s+devam ed\\w+|size (?:donecek|cevap verecek|yanit verecek))`),
  new RegExp(`(?:把您|将您|帮您|为您|把(?:这个)?对话|把(?:这次)?会话)(?:转接|转给|转到|转)(?:给|到|至)?${PESSOA.zh}`),
  new RegExp(`${PESSOA.zh}(?:会|将)(?:接手|继续|[^，]{0,4}(?:回复|答复|联系)您)`),
];

/** Or the question goes to a person, and that person answers: "I'll ask someone from the team to check and get back to you". */
const PERGUNTA_A_QUEM_RESPONDE: readonly RegExp[] = [
  new RegExp(
    `\\b(?:vou|vamos)\\s+(?:chamar|pedir a|(?:passar|encaminhar)\\s+(?:(?:o seu pedido|a sua (?:duvida|pergunta|questao|mensagem)|isto|isso)\\s+)?(?:para|pra|a|ao))\\s+${PESSOA.pt}.*?\\b(?:(?:te|lhe) respond\\w+|respond\\w+-(?:te|lhe)|fal\\w+ (?:com voce|consigo))`,
  ),
  new RegExp(
    `\\b(?:i'll|i will|i'm|i am)\\s+(?:going to\\s+)?(?:ask|call|get|asking|calling|getting|(?:pass|forward|passing|forwarding)\\s+(?:this|your (?:request|question|message))\\s+(?:on\\s+)?to)\\s+${PESSOA.en}.*?\\b(?:get back|reply|respond|write|talk) to you`,
  ),
  new RegExp(
    `\\b(?:voy|vamos) a (?:llamar a|pedir(?:le)? a|pasar (?:tu|su) (?:consulta|pregunta|duda|solicitud) a)\\s+${PESSOA.es}.*?\\b(?:te|le) respond\\w+`,
  ),
  new RegExp(
    `\\bje (?:vais (?:donc )?)?(?:demander a|appeler|transmet(?:s|tre) (?:votre|ta) (?:demande|question) a)\\s+${PESSOA.fr}.*?\\b(?:vous|te) repond\\w+`,
  ),
  new RegExp(`\\b(?:talebinizi|sorunuzu)\\s+${PESSOA.tr}\\s+(?:iletiyorum|aktariyorum).*?\\bsize (?:donecek|cevap verecek|yanit verecek)\\w*`),
  new RegExp(`(?:请|让)${PESSOA.zh}.*?(?:回复|答复|联系)您`),
];

export function afirmaQuePassou(texto: string): boolean {
  return texto
    .split(FRASES)
    .map((f) => normal(f))
    .filter((f) => !/[?？]\W*$/u.test(f) && !CONDICAO.test(f))
    .some(
      (f) =>
        f.split(ORACOES).some((o) => !NAO_FAZ.test(o) && PASSA.some((p) => p.test(o))) ||
        PERGUNTA_A_QUEM_RESPONDE.some((p) => !NAO_FAZ.test(f.match(p)?.[0] ?? 'nao')),
    );
}

const CONTADO =
  /(?:\d+|\b(?:um|uma|dois|duas|tres|cinco|dez|quinze|trinta|meia|an?|one|two|three|five|ten|half an|una?|dos|diez|media|une?|deux|trois|cinq|dix|bir|iki|bes|on)) ?(?:min\w*|h|hs|horas?|hours?|heures?|dias?|days?|jours?|semanas?|weeks?|semaines?|dakika\w*|saat\w*|gun\w*)\b|\b(?:hoje|amanha|today|tonight|tomorrow|hoy|manana|aujourd'hui|demain|bugun|yarin)\b|(?:\d+|[一两三五十半几])个?(?:分钟|小时|天)|今天|明天/u;
/** WhatsApp refuses a text of more than 4096 characters, and the notice may follow this one. */
const MAX_CARACTERES = 3500;

/** What is wrong with the text of a handover, besides what the guards of any message look for. */
export function recusaDaUltimaMensagem(texto: string, nomes?: readonly string[]): string | null {
  if (texto.length > MAX_CARACTERES) return 'texto_longo';
  // A time that nobody of the team agreed to: "somebody calls you in ten minutes".
  const comPrazo = texto
    .split(FRASES)
    .map((f) => normal(f))
    .some((f) => CONTADO.test(f) && detectHumanPromise(f, nomes));
  return comPrazo ? 'prazo_pela_equipe' : null;
}
