/**
 * Does what the customer wrote need an answer? Courtesy has to be proven, word by word: a word
 * nobody listed, a digit, a question or a file never silences a customer. What cannot be proven is
 * answered, or goes to a person.
 *
 * "Perfect, thanks" is a goodbye after "your order left" and a yes after "I can book it, just
 * confirm". So the reading depends on what we said last, and a phrase of ours that invites an
 * answer, with or without a question mark, leaves everything open. With nothing of ours before it,
 * only a thank-you closes: whatever else it is, it opens a conversation.
 *
 * A word that also greets, chooses or accepts ("salut", "one night", "until Friday", "no problem")
 * proves nothing, so it closes only next to one that does.
 */
export interface MensagemDoCliente {
  type: string;
  body: string | null;
}

const normal = (s: string): string =>
  s
    .replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F\u200D]/gu, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/[’`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

// ---- what we said ---------------------------------------------------------------------------------

const VAMOS_VER =
  'verific|verifi|confirm|confer|consult|analis|analiz|ver\\b|vejo\\b|olh|check|look|verify|find out|see\\b|pull up|revis|comprob|averigu|mir[ao]|regard|renseign|voir\\b|trat[ao]|procur|busc';
const ESPERA = new RegExp(
  [
    // "It takes a minute" and "an ideal moment to…" are answers.
    String.raw`(?<!\b(?:leva|levam|demora|demoram|takes?|prend|prennent|tarda|tardan|dura|duram|ha|in|em|en|dans) )(?:(?:so|solo|just|juste|only|apenas) )?\b(?:um|uns|un|une|one|a|bir) (?:momento|momentinho|momentito|instante|instantinho|minuto|minutinho|minutito|segundo|segundinho|segundito|bocadinho|bocado|pouquinho|moment|minute|min|second|sec|instant|dakika|saniye)\b(?! (?:ideal|perfe|para|pra|to|pour|de|d'|of))`,
    String.raw`\b(?:aguarde|aguarda|espere|espera|pera|perai|hold on|hang on|bear with|patientez|ne quittez pas|bekleyin)\b(?! (?:por si|a sua|o seu))`,
    String.raw`\b(?:vou|deixa eu|deixe-me|deixa-me|estou(?: a)?|let me|i'll|i will|we'll|voy a|dejame|dejeme|estoy|ya (?:te|le|lo)|je vais|je|laissez-moi) (?:(?:ja|lo|le|te|me|just|quickly|vite|tout de suite) )*(?:${VAMOS_VER})`,
    String.raw`\b(?:i'm|i am|we're|we are) (?:(?:just|now|currently) )*(?:check|look|verif|confirm)ing\b`,
    String.raw`\b(?:vou|voy a) (?:dar|echar|deitar) (?:uma|um|una) (?:olhada|olhadela|olho|vistazo|ojeada)\b`,
    String.raw`\b(?:consulto|verifico|reviso|averiguo|investigo|miro)\b`,
    String.raw`\b(?:que )?(?:eu )?ja (?:(?:te|lhe|o|a) )?(?:vejo|verifico|confirmo|trato|volto|retorno|digo|falo)\b`,
    String.raw`\b(?:volto ja|get back to you|be right back|je reviens|enseguida (?:te|le)|ahora (?:te|le))\b`,
    '稍等|等一下',
  ].join('|'),
  'u',
);

/** Short, no figure, no question, and it asks to wait or says "I will check": it answers nothing. */
export function soPedeParaEsperar(texto: string): boolean {
  const t = normal(texto);
  return !/[\d?？]/.test(t) && t.split(' ').length <= 16 && ESPERA.test(t);
}

/** "Can I help with anything else?": the one question a plain no closes. No alternative in it. */
const OFERTA_DE_AJUDA =
  /^(?!.*\b(?:ou|or|o|u)\b)(?=.*\b(?:ajud\w*|help|assist|ayud\w*|servir|aider|yardimci)\b).*\b(?:mais|more|else|mas|autre|baska)\b/;
/** "Anything you need, just say": asks for nothing. */
const DISPONIVEL =
  /\b(?:qualquer (?:coisa|duvida|questao)|(?:se|caso) (?:precisar|precise|tiver)(?: de)? (?:algo|alguma|mais|ajuda|duvidas?)|if you (?:need|have) (?:any|help|more|us)\w*|any (?:other )?(?:questions|doubts)|cualquier (?:cosa|duda)|si (?:necesitas?|tienes?) (?:algo|alguna|mas|ayuda|dudas)|si vous avez (?:besoin|des questions|d'autres)|n'hesitez pas)\b/;
/** A sentence that leaves something for the customer to accept, choose or say. */
const CONVITE = new RegExp(
  String.raw`\b(?:posso|podemos|podia|poderia|podera|pode|podem|consigo|quer|queres|querem|queria|quiser|quiseres|querendo|desej\w+|gostari\w+|prefer\w+|bast\w+|e so|so falta|falta|faltam|fico a|ficamos a|aguard\w+|assim que|confirm\w*|diga\w*|diz|dizer|me fal[ae]|fal[ae]|avis\w+|respond\w*|escolh\w+|indi\w+|inform\w+|envi\w+|mand[ae]\w*|pass[ae]|partilh\w+|compartilh\w+|precis[ao]\w*|necessit\w+|can|could|may|shall|should|would|want|wish|prefer|if you|let me know|just (?:say|reply|confirm|send|tell|let)|tell|say|reply|respond|choose|pick|send|share|please|whenever|once you|waiting|need|puedo|puede|puedes|pueden|quieres?|quiera|quieras|desea\w*|gustaria|solo|digame|dime|escrib\w+|elig\w+|elij\w+|respond\w+|necesit\w+|en cuanto|quedo|quedamos|espero|peux|peut|pouvons|pouvez|pourr\w+|voul\w+|souhait\w+|si vous|si tu|suffit|il faut|il me faut|il manque|dites|dis-moi|repond\w*|choisi\w+|envoy\w+|precis\w+|attend\w*|besoin|veuillez|des que|isterseniz|ister\w*|yeterli|onay\w*|lutfen|bildir\w*|secin\w*)\b|[?？¿]|吗|请|可以|需要|确认|告诉|要不要`,
  'u',
);

type NossaFala = 'nenhuma' | 'aberta' | 'oferta' | 'encerrada' | 'afirmacao';

function nossaFala(ditas: readonly string[]): NossaFala {
  const falas = ditas.filter((d) => d.trim() !== '');
  if (falas.length === 0) return 'nenhuma';
  if (falas.some(soPedeParaEsperar)) return 'aberta';
  let achado: NossaFala = 'afirmacao';
  for (const frase of falas.flatMap((d) => d.split(/(?<=[.!?？。！\n])\s*/))) {
    const t = normal(frase);
    if (OFERTA_DE_AJUDA.test(t)) achado = 'oferta';
    else if (CONVITE.test(t) && !DISPONIVEL.test(t)) return 'aberta';
  }
  if (achado === 'oferta') return achado;
  const pecas = falas.flatMap((f) => ler(f));
  return fecha(pecas) && !pecas.includes('desconhecida') ? 'encerrada' : achado;
}

// ---- what the customer said -----------------------------------------------------------------------

const lista = (s: string): string => `(?:${s.trim().split(/\s*\|\s*/).join('|')})`;
const MUITO = lista(`muito|muita|muitissimo|mto|imenso|tao|so|very|really|a lot|so much|very much|a million|many|again|mil|muchas|muchisimas|mucho|tanto|beaucoup|mille|infiniment|bien|cok|de novo|outra vez|mais uma vez|otra vez|encore une fois|vivement`);
const VOCE = lista(`a voce|a voces|a si|a vos|voce|voces|vc|vcs|viu|hein|you|u|guys|a ti|a usted|a ustedes|a todos|a todas|all|everyone|a vous|a toi|a tous|mesmo|ederim|ederiz`);
const GRATO = lista(`obrigado|obrigada|obrigados|obrigadao|brigado|brigada|brigadao|obg|obgd|valeu|vlw|grato|grata|agradecido|agradecida|agradeco|agradecemos|thanks|thank|thank you|thx|ty|cheers|much appreciated|appreciate it|appreciated|gracias|agradezco|se lo agradezco|te lo agradezco|merci|je vous remercie|je te remercie|tesekkurler|tesekkur|sagol|sag ol|sagolun`);
const GRATO_ZH = '(?:非常|太)?(?:谢谢|感谢|多谢)(?:你们?|您|啦|了)?';
const ADEUS = lista(`tchau|xau|adeus|abraco|abracos|beijo|beijos|bjs|cumprimentos|ate (?:logo|mais|ja|breve|a proxima)|bye|bye bye|goodbye|see you|see you (?:soon|later|then|there|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|take care|regards|adios|chao|chau|un saludo|un abrazo|hasta (?:luego|pronto|la proxima)|nos vemos|au revoir|a (?:bientot|demain|plus tard|plus|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|la prochaine)|cordialement|gule gule|hosca kal|再见|拜拜`);
const ARTIGO = lista(`um|uma|un|une|a`);
const BOM = lista(`bom|boa|otimo|otima|optimo|optima|excelente|lindo|feliz|good|great|nice|lovely|wonderful|buen|buena|bonito|bonne|bon|belle|excellente|agreable`);
const TEMPO = lista(`dia|tarde|noite|semana|fim de semana|fds|final de semana|domingo|sabado|feriado|trabalho|descanso|continuacao|day|night|evening|afternoon|weekend|week|rest of your day|one|noche|finde|fin de semana|jornada|journee|soiree|nuit|week-end|apres-midi|fin de journee|continuation`);
const VOTO = `(?:(?:tenha|tenham|tenhas|tem|passe|have|enjoy|que tenga|que tengas|tenga|ten|que pase|que pases|pase|passez) )?(?:${ARTIGO} )?${BOM}(?: ${BOM})? ${TEMPO}`;
const GENTIL = lista(`muito amavel|muy amable|que amavel|tres aimable|c'est gentil|very kind|so kind|you've been (?:very|so|really) (?:helpful|kind)|que deus (?:abencoe|te abencoe|lhe abencoe)|deus (?:abencoe|te abencoe|lhe abencoe)|god bless(?: you)?|dios (?:te|le) bendiga|igualmente|likewise|you too|para si tambem|pra voce tambem|para voce tambem|a si tambem|pareillement|a vous aussi|de nada|you're welcome|de rien`);
// What is thanked for is a closed list: "thanks for the broken parcel" is a complaint.
const DET = lista(`o|a|os|as|the|your|la|el|le|les|los|las|l|sua|seu|suas|tua|teu|vossa|vosso|toda|todo|all|all your|tu|su|tus|sus|toda la|toda su|toda tu|votre|vos|ta|ton|toute|tout|this|that|tanta|tanto`);
const QUAL = lista(`rapida|rapido|quick|prompt|fast|great|good|kind|excelente|otimo|otima|boa|bom|buena|buen|super|rapide|bon|bonne|vossa|sua`);
const COISA = lista(`ajuda|atencao|rapidez|resposta|informacao|informacoes|info|esclarecimento|esclarecimentos|atendimento|paciencia|disponibilidade|simpatia|tempo|apoio|suporte|gentileza|carinho|retorno|servico|cuidado|preocupacao|help|reply|response|answer|information|time|patience|support|service|assistance|kindness|attention|update|heads up|ayuda|atencion|respuesta|informacion|amabilidad|tiempo|apoyo|servicio|disponibilidad|aide|reponse|informations|infos|gentillesse|temps|accueil|disponibilite|ajudar|ajudarem|responder|responderem|esclarecer|helping|replying|getting back to me|ayudar|ayudarme|responderme|m'avoir aide|m'avoir repondu|isso|isto|tudo|esto|eso|todo|this|that|everything|cela|ca|tout`);
const POR = lista(`por|pela|pelo|pelas|pelos|for|pour|de|d`);
const COMPLEMENTO = ` ${POR} (?:${DET} ){0,2}(?:${QUAL} )?${COISA}(?: ${QUAL})?`;
const ACEITA = lista(`ok|okay|okey|k|oki|perfeito|perfeita|otimo|optimo|otima|excelente|maravilha|maravilhoso|show|show de bola|beleza|blz|joia|certo|certinho|fixe|impecavel|combinado|fechado|ta|ta bom|ta certo|ta bem|tudo bem|tudo certo|esta bem|esta bom|esta otimo|esta certo|tranquilo|top|legal|massa|bacana|entendi|entendido|percebi|percebido|compreendido|ciente|anotado|great|perfect|awesome|excellent|amazing|brilliant|lovely|nice|cool|wonderful|fantastic|fine|good|all good|no problem|sem problema|sounds good|sounds great|got it|understood|noted|will do|alright|all right|right|that's great|that's perfect|perfecto|perfecta|genial|vale|estupendo|fenomenal|listo|bueno|muy bien|bien|de acuerdo|esta bien|comprendido|que bien|parfait|super|d'accord|tres bien|entendu|compris|c'est note|c'est parfait|c'est bon|note|ca marche|nickel|impeccable|dac|tamam|peki|好的|好|嗯`);
const SIM = lista(`sim|claro|pode ser|isso|isso mesmo|exato|exatamente|yes|yep|yeah|sure|si|claro que si|oui|bien sur|evet|是|是的`);
const RECUSA = lista(`nao|no|nope|non|agora nao|por agora|por ora|por enquanto|de momento|por ahora|ahora no|for now|not now|pas maintenant|pour le moment|pour l'instant|estou bem|i'm good|im good|i'm all set|all set|ca ira`);
const BASTA = lista(`nada mais|mais nada|nada mas|nothing else|rien d'autre|e tudo|isso e tudo|e so|e so isso|e so isto|so isso|so isso mesmo|so isto|era so isso|eso es todo|es todo|that's all|that is all|that's it|that'll be all|c'est tout|ce sera tout`);
const LIGA = lista(`viu|hein|e|y|and|et|entao|then|so|pois|mesmo|para si|para voce|pra voce|for you|para ti|pour vous|a si|sr|sra|senhor|senhora|dr|dra|doutor|doutora|sir|madam|mate|man|amigo|amiga|querido|querida|senor|senora|doctor|doctora|monsieur|madame|pessoal|equipa|equipe|time|team|equipo|l'equipe|亲`);
/** Opens a conversation as often as it ends one. */
const SAUDACAO = lista(`salut|saludos|saudacoes|bom dia|boa tarde|boa noite|bom (?:domingo|sabado|feriado)|good day|good morning|good afternoon|good evening|buen dia|buena tarde|buena noche|buenas|buenas tardes|buenas noches|buenos dias|bonjour|bonsoir`);
/** "Until Friday": a goodbye, or a deadline. */
const ATE_QUANDO = lista(`ate (?:amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)|hasta (?:manana|el lunes|el martes|el miercoles|el jueves|el viernes|el sabado|el domingo)`);
/** A wave calls as much as it leaves, and a flower may be the one the customer wants. */
const EMOJI_NEUTRO = /[\u{1F44B}\u{1F339}\u{1F337}\u{1F338}\u{1F490}\u{1F33B}]/gu;
const EMOJI_FECHA = /[\u{1F600}-\u{1F60D}\u{1F617}-\u{1F61A}\u{1F642}\u{1F917}\u{1F970}\u{1F973}\u{1F90D}\u{1F90E}\u{1F493}-\u{1F49F}\u2764\u2665\u{1F64C}\u{1F64F}\u{1F44F}\u{1F91D}\u{1F389}\u2728\u2B50\u{1F31F}\u2600\u263A]/gu;
const EMOJI_ACEITA = /[\u{1F44D}\u{1F44C}\u{1F44A}\u2705\u2714\u{1F4AA}\u{1F4AF}\u{1F919}]/gu;

const inteira = (...partes: string[]) => new RegExp(`^(?:${partes.join('|')})$`, 'u');
const AGRADECE = `(?:${MUITO} )*${GRATO}(?: ${MUITO})*(?: ${VOCE})*(?: ${MUITO})*(?:${COMPLEMENTO})?`;

type Peca = 'agradece' | 'fecha' | 'sorri' | 'aceita' | 'sim' | 'recusa' | 'basta' | 'neutra' | 'desconhecida';
const LEITURAS: ReadonlyArray<readonly [Peca, RegExp]> = [
  ['neutra', inteira(SAUDACAO, ATE_QUANDO)],
  ['agradece', inteira(AGRADECE, GRATO_ZH)],
  ['fecha', inteira(ADEUS, VOTO, GENTIL)],
  ['aceita', inteira(ACEITA)],
  ['sim', inteira(SIM)],
  ['basta', inteira(BASTA)],
  ['recusa', inteira(RECUSA)],
  ['neutra', inteira(LIGA)],
];

const EMOJIS: ReadonlyArray<readonly [Peca, RegExp]> = [
  ['sorri', EMOJI_FECHA],
  ['aceita', EMOJI_ACEITA],
  ['neutra', EMOJI_NEUTRO],
];

/** Longest known run first, sentence by sentence. */
function ler(corpo: string): Peca[] {
  const t = normal(corpo);
  const pecas: Peca[] = [];
  let limpo = t;
  for (const [peca, emoji] of EMOJIS) {
    const sem = limpo.replace(emoji, ' ');
    if (sem !== limpo) pecas.push(peca);
    limpo = sem;
  }
  if (/[^\p{L}\s¡.,!;:…'’"()\-–—。！，、~]/u.test(limpo)) return ['desconhecida'];
  for (const frase of limpo.split(/[¡.,!;:…"()–—。！，、~]+| - /)) {
    const palavras = frase.split(' ').filter(Boolean);
    for (let i = 0; i < palavras.length; ) {
      let n = palavras.length - i;
      let lida: Peca | undefined;
      for (; n > 0; n--) {
        const trecho = palavras.slice(i, i + n).join(' ');
        lida = LEITURAS.find(([, r]) => r.test(trecho))?.[0];
        if (lida) break;
      }
      pecas.push(lida ?? 'desconhecida');
      i += Math.max(n, 1);
    }
  }
  return pecas;
}

/** A smile closes by itself, not next to a greeting or a name: "good morning 😊" opens. */
const fecha = (pecas: readonly Peca[]): boolean =>
  pecas.includes('agradece') || pecas.includes('fecha') || (pecas.includes('sorri') && !pecas.includes('neutra'));

/**
 * Every message the customer sent since our last complete answer, read together against everything we
 * said in the meantime. Accepting something never closes by itself; "no" closes only an offer of
 * more help.
 */
export function nadaPedido(mensagens: readonly MensagemDoCliente[], ditasPorNos: readonly string[]): boolean {
  if (mensagens.length === 0 || mensagens.some((m) => m.type !== 'text')) return false;
  const pecas = mensagens.flatMap((m) => ler(m.body ?? ''));
  const tem = (p: Peca) => pecas.includes(p);
  if (tem('desconhecida') || tem('sim')) return false;
  switch (nossaFala(ditasPorNos)) {
    case 'aberta':
      return false;
    case 'oferta':
      return fecha(pecas) || tem('recusa') || tem('basta');
    case 'nenhuma':
      return tem('agradece') && !tem('recusa');
    case 'encerrada':
      return fecha(pecas) && !tem('recusa');
    // A statement may be an invitation we did not recognize: accepting it is not a goodbye.
    case 'afirmacao':
      return fecha(pecas) && !tem('recusa') && !tem('aceita');
  }
}
