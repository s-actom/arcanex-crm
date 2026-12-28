/**
 * What a message of ours leaves pending, read from its text, in the languages of the product:
 * "I will check" (once the turn ends nobody comes back to it) and "somebody will answer you" (true
 * only if somebody was called). The model is asked to say it (`ainda_falta_responder`); this is the
 * net for when it does not, or says it wrong.
 *
 * Built from what a promise is made of, not from phrases: who commits (I, or somebody of the team),
 * to what (checking, asking, coming back), and when. A report ("I see that it left"), an offer ("shall
 * I ask a colleague?"), a rule ("if you like, I can…") and what already happened are not promises.
 * The Portuguese of `human-promise.ts` came first and stays as it is; this adds the other languages
 * and the Portuguese it does not know.
 */

/** Lower case, no accents, straight quotes, single spaces. */
export const normal = (s: string): string =>
  s
    .replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F\u200D]/gu, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/œ/g, 'oe')
    .replace(/[’`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

/** The clauses that end in a stop or a colon, hyphens open ("confirmo-lhe"), emoji out. */
const frases = (texto: string): string[] =>
  texto
    .split(/\n+/)
    .flatMap((linha) =>
      normal(linha)
        .replace(/\p{Extended_Pictographic}/gu, ' ')
        .replace(/(?<=\p{L})-(?=\p{L})/gu, ' ')
        // A dash, and the mark that opens a question, part the clauses as a comma does.
        .replace(/\s*[—–]+\s*|\s-\s|(?<=[\p{L}\p{N}] )¿/gu, ', ')
        .replace(/[¡¿"“”«»*_]/g, '')
        .split(/(?<=[.!?…;:])\s+|(?<=[。！？；])/u),
    )
    .map((f) => f.replace(/\s+/g, ' ').trim())
    .filter((f) => /[\p{L}\p{N}]/u.test(f));

const ou = (...partes: string[]): string => `(?:${partes.join('|')})`;
/** Up to `n` words in the same clause, none of which hands the action to the customer. */
const ate = (n: number): string =>
  String.raw`(?:(?!(?:pode|podes|podem|puedes?|pueden|pouvez|peux|can|could|may|might|would)\b)[^\s.!?…;:]+ ){0,${n}}?`;

/** "If you like, …": an offer. The customer decides. */
const OFERTA =
  /^(?:\S+ ){0,2}?(?:se|caso|if|si|eger|如果|若)\b.*(?:quiser|quiseres|preferir|preferires|desejar|querendo|like|want|prefer|quieres?|quiera|prefieres?|prefiera|desea|voulez|veux|souhait|prefer|isterseniz|需要|愿意|想)/;
const ehPergunta = (f: string): boolean => /[?？]$/.test(f);

// ---- somebody else -------------------------------------------------------------------------------

/**
 * Per language: the people of the company, how we hand something over to them, and how they come back
 * to the customer. The first two in this order, the last one anywhere in the sentence.
 */
interface Passagem {
  alguem: string;
  entrego: string;
  vem: string;
}

/** What the company comes to do, or where it is: the answer to "when", not a promise to come back. */
const TRABALHO = {
  pt: '(?:ser|estar|ter|haver|entregar|levar|trazer|instalar|montar|chegar|ir|vir|passar|visitar|recolher|limpar|abrir|fechar|receber|esperar|preparar|fazer|buscar|recebe|reparar|arranjar|participar|ficar|servir)\\b',
  en: "(?:be|have|deliver|bring|take you|install|come(?! back)|arrive|visit|pick you|collect|clean|open|close|receive|wait|prepare|do|make|repair|fix|meet|greet|serve|stay|not|never|show|guide|drop)\\b",
  es: '(?:ser|estar|tener|haber|entregar|llevar|traer|instalar|montar|llegar|ir|venir|pasar|visitar|recoger|limpiar|abrir|cerrar|recibir(?!l| (?:la|una) (?:llamada|respuesta))|esperar|preparar|hacer|reparar|arreglar|quedar|servir)[a-z]*',
  fr: "(?:etre|avoir|livrer|apporter|installer|monter|arriver|aller|venir|passer|visiter|recuperer|nettoyer|ouvrir|fermer|recevoir|attendre|accueillir|preparer|faire|reparer|rester|servir)\\b",
};
/** Said of the day of the appointment, by whoever will be there. */
const NO_DIA =
  /\b(?:(?:na|no|durante a|durante o|em) (?:sua |seu |propria )?(?:consulta|avaliacao|visita|aula|sessao|dia)|(?:at|during) (?:the|your) (?:\S+ )?(?:appointment|visit|consultation|class|session)|on the day|(?:en|durante) (?:la|tu|su|el) (?:cita|consulta|visita|clase|sesion|dia)|(?:lors|pendant|au cours) d\S* (?:\S+ )?(?:rendez vous|consultation|visite|seance|cours)|randevu\S*da|muayene\S*de)\b|(?:就诊|到店|当天|现场)/;

const DETERMINANTE_PT = String.raw`(?:(?:o|a|os|as|ao|aos|um|uma|do|da|dos|das|no|na|pelo|pela|meu|minha|meus|minhas|nosso|nossa|nossos|nossas|outro|outra|algum|alguma) ){0,3}`;

const PASSAGENS: readonly Passagem[] = [
  {
    alguem: ou(
      'alguem',
      'uma? (?:pessoa|humano)',
      String.raw`${DETERMINANTE_PT}(?:colegas?|equip[ae]s?|time|funcionari[oa]s?|colaborador(?:a|es|as)?|responsave(?:l|is)|gerentes?|gestor(?:a|es)?|supervisor(?:a|es)?|encarregad[oa]s?|assistentes? human[oa]s?|atendentes?|operador(?:a|es)?|especialistas?|consultor(?:a|es)?|comercia(?:l|is)|departamento|set?c?tor|apoio(?: ao cliente)?|suporte|gerencia|direcao|administracao|contabilidade|financeiro|chefes?|chefia|patrao|don[oa]s?|proprietari[oa]s?|pessoal (?:d\S+)|pessoa (?:responsavel|encarregada|que trata|certa))`,
    ),
    entrego: ou(
      String.raw`(?:vou|vamos|irei|iremos|acab(?:o|ei|amos) de|estou|estamos|to|deix[ae] (?:me|eu)|me deix[ae]|preciso|precisamos|ten(?:ho|emos)|fico de|terei) ${ate(3)}(?:chamar|pedir|passar|transferir|encaminhar|reencaminhar|enviar|transmitir|contacta?r|avisar|informar|acionar|escalar|partilhar|colocar|por|direcionar|repassar|comunicar|notificar|solicitar|reportar|deixar|entregar|confiar|alertar|perguntar|consultar|dar conhecimento|precisar)`,
      String.raw`(?:vou|vamos|irei|estou|preciso|precisamos|ten(?:ho|emos)|deix[ae] (?:me|eu)) ${ate(3)}(?:falar|confirmar|verificar|ver|validar|conferir|esclarecer|tratar|articular) ${ate(6)}(?:com|junto d[aeo]s?)`,
      '(?:passo|transmito|encaminho|reencaminho|transfiro|chamo|peco|aviso|contacto|aciono|escalo|repasso|comunico|notifico|coloco|direciono|reporto|deixo|confio|preciso(?! que)|dei conhecimento|passei|transmiti|encaminhei|reencaminhei|transferi|chamei|pedi|avisei|contactei|acionei|notifiquei|reportei|deixei|repassei)',
      String.raw`(?:foi|fica|ficou|sera|segue|seguiu) (?:\S+ )?(?:(?:enviad|encaminhad|reencaminhad|transmitid|passad|transferid|reportad)[oa]s?|entregue|para)`,
    ),
    vem: ou(
      String.raw`(?:vai|vao|ira|irao|devera|deverao) ${ate(2)}(?!${TRABALHO.pt})[a-z]+[aei]r`,
      '(?:lhe|te|vos) (?:responde|contacta|contata|liga|telefona|confirma|escreve|diz|da|fala|chama|retorna|avisa|informa)m?',
      '(?:o|a) (?:contacta|contata)m?',
      '(?:responde|contacta|contata|liga|telefona|confirma|escreve|diz|da|fala|avisa|informa)m? (?:lhe|te|o|a|consigo)',
      'da(?:r|rao)? (?:lhe )?seguimento',
      '(?:continua|segue|assume)(?:ra)? (?:a conversa|daqui|por aqui|com voce|consigo|contigo)',
      'trata d(?:isso|isto|o resto|este assunto|o assunto)',
      'entram? em conta\\w+',
      '(?:responde|contacta|contata|liga|telefona|confirma|escreve|retorna|avisa|informa|ajuda|atende|verifica|analisa|trata|assumi|da|di|entra)ra(?:o)?',
    ),
  },
  {
    alguem: ou(
      'someone',
      'somebody',
      'a (?:real |human |live )?(?:person|human)(?! (?:can|must|needs))',
      String.raw`(?:a|an|the|our|my|another|one of (?:our|my|the)|any of (?:our|my|the)) (?:(?!your\b)[^\s.!?,;:]+ ){0,3}?(?:team|teammates?|staff|colleagues?|co-?workers?|managers?|supervisors?|specialists?|advis[eo]rs?|consultants?|agents?|representatives?|support|department|humans?|crew|owners?|boss|management|person (?:in charge|responsible|who))`,
    ),
    entrego: ou(
      String.raw`(?:i'll|i will|i'm|i am|we'll|we will|we're|we are|let me|i need to|i have to|i must|we need to|we have to|i've|i have|we've|we have|i just|i) ${ate(3)}(?:ask|asking|asked|pass|passing|passed|forward|forwarding|forwarded|transfer|transferring|transferred|hand|handing|handed|call|calling|get|getting|bring|bringing|consult|consulting|notify|notifying|notified|alert|alerting|alerted|inform|informing|informed|escalate|escalating|escalated|connect|connecting|refer|referring|referred|contact|contacting|contacted|flag|flagging|flagged|send|sending|sent|share|sharing|shared|loop|looping|put|putting|raise|raising|raised|request|requesting|requested|report|reporting|reported|assign|assigning|assigned|find|finding|make sure|have|having|let|letting|told|tell|telling|leave|leaving|left)`,
      String.raw`(?:i'll|i will|i'm|i am|we'll|we will|let me|i need to|i have to|i must|we need to|i've|we've) ${ate(3)}(?:check|checking|confirm|confirming|verify|verifying|speak|speaking|talk|talking|discuss|discussing|review|reviewing|follow up|following up|reach out|reaching out) ${ate(5)}(?:with|to)`,
      '^(?:\\S+,? )?(?:passing|forwarding|transferring|handing|connecting|escalating|sending|asking|calling)',
      String.raw`(?:i|we)(?:'ll)? (?:(?!don't)\S+ )?need`,
      '(?:has been|have been|was|were|is being|will be) (?:passed|sent|forwarded|escalated|transferred|handed|assigned|reported|shared|referred)',
    ),
    vem: ou(
      String.raw`(?:will|'ll|is going to|are going to|shall) (?:then |also |soon |shortly |personally |now |just )*(?:be (?:in touch|with you|calling|contacting|writing|back|happy)|(?!${TRABALHO.en})[a-z]+)`,
      String.raw`you(?:'ll| will) (?:hear (?:back )?from|be (?:contacted|called|helped|assisted|attended|answered))`,
      '(?:is taking|takes) (?:over|it from here)',
      '(?<!(?:can|could|may|might|to) )(?:(?:gets?|comes?) back to you|reach(?:es)? out to you|contacts? you|repl(?:y|ies) to you|writes? to you|calls? you)',
      '(?:has|have) been (?:notified|informed|alerted|asked|told)',
    ),
  },
  {
    alguem: ou(
      'alguien',
      'una? (?:persona|humano)',
      String.raw`(?:un|una|uno de|una de|el|la|al|los|las|del|mi|mis|nuestr[oa]s?|otr[oa]) (?:[^\s.!?,;:]+ ){0,2}?(?:companer[oa]s?|equipos?|encargad[oa]s?|responsables?|gerentes?|supervisor(?:a|es)?|asesor(?:a|es)?|consultor(?:a|es)?|agentes?|especialistas?|departamento|colegas?|soporte|personal|comercial(?:es)?|gerencia|direccion|duen[oa]s?|jef[ea]s?|propietari[oa]s?|persona (?:encargada|responsable|que))`,
      'administracion',
    ),
    entrego: ou(
      String.raw`(?:voy a|vamos a|acab(?:o|amos) de|dej[ae]me|dej[ae] que|permit[ae]me|estoy|estamos|tengo que|tenemos que|necesito|debo|he|hemos) ${ate(3)}(?:llam|ped|pid|pas|transf[ei]r|deriv|traslad|envi|transmit|remit|reenvi|contact|avis|inform|escal|compart|pon|conect|comunic|notific|solicit|report|dej|pregunt|consult|alert|busc)\w*`,
      String.raw`(?:voy a|vamos a|dej[ae]me|tengo que|necesito|debo|he|hemos|estoy) ${ate(3)}(?:habl|confirm|verific|revis|comprob|valid|ver|consult)\w* ${ate(6)}con`,
      'necesito(?! que)',
      '(?:hago|hare|voy a hacer|he hecho) llegar',
      'ya (?:le |les |lo |la )?(?:informe|avise|pase|traslade|comunique|transmiti|pedi|derive|notifique|reporte)',
      '(?:paso|traslado|derivo|transfiero|transmito|remito|reenvio|aviso|llamo|pido|notifico|escalo|comunico|pongo|dejo|conecto|comparto)',
      String.raw`(?:ha sido|fue|sera|queda|quedo) (?:\S+ )?(?:enviad|pasad|trasladad|derivad|transferid|remitid|transmitid|asignad)[oa]s?`,
    ),
    vem: ou(
      String.raw`(?:va|van|vas) a ${ate(1)}(?!${TRABALHO.es})(?:[a-z]+[aei]r(?:[lts]\S*)?|recibir (?:la|una) (?:llamada|respuesta))`,
      'se (?:encarga|ocupa|comunica|pone en)n?',
      '(?:sigue|continua|toma el relevo)n?',
      '(?:te|le|os|les)(?: lo)? (?:responde|contacta|llama|confirma|escribe|contesta|dice|da|avisa|informa|contacten|llamen|escriban|respondan|llame|contacte|escriba)n?',
      '(?:respondera|contactara|llamara|revisara|confirmara|ayudara|atendera|escribira|pondra|encargara|ocupara|dara|verificara|contestara|comunicara|comprobara|dira|seguira|resolvera|hablara|mirara|mandara|continuara|gestionara|tratara|informara|avisara|estudiara|enviara|analizara|valorara|buscara|ofrecera|propondra|entrara)n?',
      '(?:seras?|sera usted) (?:contactad|atendid|llamad)[oa]',
    ),
  },
  {
    alguem: ou(
      "quelqu'un",
      'une? (?:personne|humain)',
      String.raw`(?:(?:un|une|un de|une de|l'un de|l'une de|le|la|les|au|aux|mon|ma|mes|notre|nos|a|de) ){0,3}(?:l')?(?:(?!votre\b|vos\b)[^\s.!?,;:]+ (?:de |du |d')?(?:l'|notre |nos )?)?(?<!votre |vos )(?:collegues?|collaborat(?:eurs?|rices?)|equipes?|responsables?|conseill(?:er|ere|ers|eres)|specialistes?|gerante?s?|managers?|superviseurs?|agents?|personnel|patronn?e?s?|chefs?|direction|gerance|proprietaires?|personne (?:chargee|responsable|en charge|qui)|service(?: \S+)?)`,
    ),
    entrego: ou(
      String.raw`(?:je vais|nous allons|on va|je viens de|nous venons de|(?:laissez|laisse) moi|je dois|nous devons|j'ai|nous avons|je suis|j'aimerais|je voudrais|je|nous|on) ${ate(4)}(?:demande[rz]?|transmet\w*|transmis|pass(?:e|er|ons)|transfer(?:e|er|ons)|previen\w*|preveni[r]?|prevenu|appel(?:er|le|ons)|contact(?:er|e|ons)|sollicit(?:er|e|ons)|inform(?:er|e|ons)|alert(?:er|e|ons)|signal(?:er|e|ons)|confi(?:er|e|ons)|consult(?:er|e|ons)|remont(?:er|e|ons)|remets|remettre|envo(?:yer|ie|yons)|partag(?:er|e|eons)|mett(?:re|ons)|mets|laiss(?:er|e|ons)|avert\w+|faire (?:suivre|appel|remonter|passer|parvenir)|fais (?:suivre|appel|remonter|passer|parvenir)|besoin)`,
      String.raw`(?:je vais|nous allons|on va|laissez moi|je dois|j'ai|je) ${ate(3)}(?:voir|parler|discuter|confirmer|verifier|valider|faire le point) ${ate(5)}(?:avec|a|aupres de)`,
      '(?:a ete|est|sera) (?:transmise?|envoyee?|confiee?|transferee?|remontee?|signalee?|passee?)',
    ),
    vem: ou(
      String.raw`(?:va|vont) (?:vous |te |ensuite |bientot |s'en |y )*(?!${TRABALHO.fr})[a-z]+(?:er|ir|re)`,
      '(?:repond|contacte|recontacte|rappelle|appelle|ecri|verifie|confirme|regarde|aide|occupe|donne|traite|reviend|examine|etudie|tiend|prend|poursuiv|continue|charge|envoie|enver|propose|recherche|trouve|rejoind)r?(?:a|ont)',
      'prend (?:la suite|le relais|en charge)',
      '(?:vous|te) (?:repond|contacte|recontacte|rappelle|appelle|ecrit|confirme|donne|tient)(?:nt)?',
      '(?:serez|seras) (?:contacte|recontacte|rappele|appele)e?s?',
    ),
  },
];

/** Asking them is also something the AI cannot do, but the parcel may simply be there. */
const LUGAR = String.raw`(?:o |a |ao |as |os |the |our |el |la |al |le |l'|au |nosso |nossa |nuestro |nuestra |notre )*(?:armazem|loja|fabrica|fornecedor|transportadora|cozinha|oficina|warehouse|store|shop|supplier|courier|kitchen|workshop|almacen|tienda|proveedor|transportista|cocina|taller|entrepot|magasin|fournisseur|transporteur|cuisine|atelier)`;
/** Whoever visits the customer. "The technician comes on Friday" answers; that they will call promises. */
const TECNICO = String.raw`(?:um|uma|o|a|do|no|ao|dos|nossos|nosso|an|the|our|of|un|el|al|del|de|nuestros|nuestro|le|les|nos|notre) (?:tecnic[oa]s?|technicians?|engineers?|techniciens?|techniciennes?)`;

// Dutch separates the verb from its particle: "ik verbind u door", "ik zal u doorverbinden".
const PESSOA_NL = "(?:iemand(?: van (?:ons|het) team)?|(?:een van (?:onze|mijn)|een|de|het|mijn|onze|ons) (?:collega(?:'s)?|medewerkers?|team|klantenservice|adviseur|specialist|manager|teamlid))";
const AGORA_NL = '(?:(?:nu|meteen|direct|zo|straks|zo snel mogelijk|binnenkort|vandaag|vanmiddag|morgen) )?';
const GESPREK_NL = '(?:(?:het|dit|uw|je) gesprek|(?:de|deze|uw|je) (?:chat|zaak))';
const VERZOEK_NL = ou(GESPREK_NL, 'dit', 'dat', 'het', '(?:uw|je) (?:vraag|verzoek|bericht|dossier)');
const STELLING_NL = String.raw`^(?!.*\b(?:als|indien|zodra|wanneer|nadat|voordat|tenzij|misschien|mogelijk dat)\b).*\b`;
const PASSA_NL = ou(
  `ik verbind (?:u|je) ${AGORA_NL}(?:(?:door )?met|door naar) ${PESSOA_NL}`,
  `ik (?:zal|ga) (?:u|je) ${AGORA_NL}(?:doorverbinden met ${PESSOA_NL}|met ${PESSOA_NL} doorverbinden)`,
  `ik (?:draag ${GESPREK_NL} ${AGORA_NL}over aan|zet (?:u|je|${GESPREK_NL}) ${AGORA_NL}door naar) ${PESSOA_NL}`,
  `ik (?:zal|ga) ${GESPREK_NL} ${AGORA_NL}overdragen aan ${PESSOA_NL}`,
  `${PESSOA_NL} (?:neemt ${GESPREK_NL} ${AGORA_NL}over|zal ${GESPREK_NL} ${AGORA_NL}overnemen|helpt (?:u|je) ${AGORA_NL}verder)`,
);
const RESPONDE_NL = `${PESSOA_NL} ${ou(
  `belt (?:u|je) ${AGORA_NL}terug`,
  `neemt ${AGORA_NL}contact (?:met (?:u|je) op|op met (?:u|je))`,
  `zal (?:u|je) ${AGORA_NL}(?:antwoorden|terugbellen|helpen|contacteren)`,
  `zal ${AGORA_NL}contact met (?:u|je) opnemen`,
)}`;
// Asking a colleague promises human involvement but does not announce a takeover.
export const ANUNCIA_PESSOA_NL = new RegExp(String.raw`${STELLING_NL}${ou(PASSA_NL, RESPONDE_NL)}\b`);

/** The AI hands it over, or asks: "I'll pass this on to a colleague", "I need to check with the team". */
const PASSO_A_ALGUEM: readonly RegExp[] = [
  String.raw`${STELLING_NL}${PASSA_NL}\b`,
  String.raw`${STELLING_NL}ik (?:vraag (?:het |dit |dat )?(?:even )?(?:na bij |aan )?${PESSOA_NL}|schakel ${PESSOA_NL} in)\b`,
  String.raw`${STELLING_NL}ik (?:geef|stuur) ${VERZOEK_NL} door (?:aan|naar) ${PESSOA_NL}\b`,
  String.raw`${STELLING_NL}ik (?:zal|ga) ${VERZOEK_NL} (?:even )?(?:(?:doorgeven aan|doorsturen naar|navragen bij) ${PESSOA_NL}|(?:aan|naar|bij) ${PESSOA_NL} (?:doorgeven|doorsturen|navragen))\b`,
  String.raw`${STELLING_NL}ik neem ${AGORA_NL}contact (?:op met ${PESSOA_NL}|met ${PESSOA_NL} op)\b`,
  String.raw`\bik heb ${VERZOEK_NL} (?:al )?(?:(?:doorgegeven aan|doorgestuurd naar|overgedragen aan) ${PESSOA_NL}|(?:aan|naar) ${PESSOA_NL} (?:doorgegeven|doorgestuurd|overgedragen))\b`,
  ...PASSAGENS.map((l) => String.raw`\b${l.entrego} ${ate(9)}(?:a |con |para |com |to |with |avec )?${l.alguem}\b`),
  // "I'll flag it for somebody to look at", "para que la vea una persona".
  ...PASSAGENS.map(
    (l) => String.raw`^(?=(?:.* )?(?:vou|estou|deix[eoa]|voy a|estoy|dejo|he|je vais|je|j'ai|i'll|i will|i'm|i've|let me)\b).*\b(?:para que|pour que?|so that|so|for) ?'?${ate(4)}${l.alguem}\b`,
  ),
  // The place where they are.
  String.raw`\b(?:vou|vamos|irei|estou|preciso|precisamos|ten(?:ho|emos)|deix[ae] (?:me|eu)) ${ate(3)}(?:(?:pedir|perguntar|solicitar|consultar) ${ate(5)}(?:a|ao|na|no|com)|consultar|(?:falar|confirmar|verificar|ver|validar) ${ate(5)}(?:com|junto d[aeo])) ${LUGAR}\b`,
  String.raw`\b(?:i'll|i will|i'm|i am|we'll|we will|we're|let me|i need to|i have to|we need to) ${ate(3)}(?:(?:check|checking|confirm|confirming|verify|verifying|speak|speaking|talk|talking|follow up) ${ate(5)}(?:with|to)|ask|asking|contact|contacting|call|calling) ${LUGAR}\b`,
  String.raw`\b(?:voy a|vamos a|dej[ae]me|tengo que|necesito|debo|estoy) ${ate(3)}(?:pregunt|consult|ped|confirm|verific|habl|solicit)\w* ${ate(5)}(?:a|al|en|con) ${LUGAR}\b`,
  String.raw`\b(?:je vais|nous allons|on va|laissez moi|je dois|je) ${ate(3)}(?:demander|voir|confirmer|verifier|contacter|demande|appeler) ${ate(5)}(?:(?:a|avec|aupres de) )?${LUGAR}\b`,
  // A technician.
  String.raw`\b(?:(?:vou|vamos|preciso de) ${ate(2)}(?:chamar|pedir|falar com|perguntar)|(?:i'll|i will|let me|i need to|i'm going to) ${ate(1)}(?:get|ask|call|check with|speak (?:to|with)|have)|(?:voy a|tengo que|dej[ae]me) ${ate(1)}(?:llamar|pedir|avisar|hablar con|preguntar)|(?:je vais|laissez moi|je dois) ${ate(1)}(?:demander|appeler|voir avec)) ${ate(4)}${TECNICO}\b`,
  // Turkish, where the verb comes last: "I am passing your request to our team". A question already
  // asked is a report, and its answer comes next.
  String.raw`\b(?:ekib|ekip|arkadas|yetkili|uzman|temsilci|danisman|sorumlu|meslektas|calisan|departman|yonetici|mudur|patron|sahib|sef|muhasebe|depo|magaza|birinden|birine)\w*(?: [^\s.!?]+){0,5}? (?:(?:ilet|aktar|yonlendir|sor|danis|bildir|haber ver|bagl|gonder|konus|gorus|yardim ist|ist|rica)\w*(?:iyor|uyor|acag|eceg|ayim|eyim|elim|alim)\w*|(?:ilet|aktar|yonlendir|bildir|haber ver|gonder|bagl)\w*(?:ildi|tim|dim|dum|tum|tik|dik))\b`,
  // Chinese: we, or "already", and the people after the verb.
  '(?<!可以)(?:我|我们|这边|这就|马上|现在|已经|已)(?:(?!可以|(?<!尽可)能)[^。！？，,您你]){0,6}(?:帮您|为您|给您|把您[^。！？，,]{0,8}|将您[^。！？，,]{0,8})?(?:转接|转交|转达|转给|转到|转|请示|请|让|叫|找|(?:联系|咨询|询问|问)(?![过了到])|转告|通知|告知|汇报|安排|反馈给?|交给|向)[^。！？，,]{0,6}(?:同事|工作人员|人工|客服|专员|专家|团队|负责人|专人|他|她|人帮|人来|人联系|顾问|经理|店长|老板|主管|部门?|仓库|店员|技术人员)',
].map((p) => new RegExp(p, 'u'));

/** They will act: "someone from the team will get back to you", "um colega liga-lhe". */
const ALGUEM_VAI: readonly RegExp[] = [
  String.raw`${STELLING_NL}${RESPONDE_NL}\b`,
  ...PASSAGENS.map((l) => String.raw`^(?=.*\b${l.alguem}\b).*(?<![\p{L}])${l.vem}\b(?! se\b)`),
  // A technician.
  String.raw`\b${TECNICO}\b,? ${ate(3)}(?:vai (?:contactar|ligar|responder)|ira (?:contacta|ligar|responder)\S*|(?:contactar|ligar|responder|telefonar)a|(?:lhe|te) (?:liga|responde|contacta)|(?:liga|responde|contacta) (?:lhe|te)|will (?:call|contact|reply|get back|be in touch|reach out|message|email)|(?:te|le) (?:llamara|contactara|respondera|escribira)|(?:va a|se pondra en) (?:contact|llam|respond)\w*|vous (?:contactera|rappellera|repondra)|va vous (?:contacter|rappeler|repondre))\b`,
  String.raw`\b(?:ekib|ekip|arkadas|yetkili|uzman|temsilci|danisman|sorumlu|musteri hizmet|meslektas|calisan|departman|teknisyen|yonetici|mudur|patron|sahib|birisi|biri)\w*(?: [^\s.!?]+){0,6}? (?:(?!gel|ol|getir|teslim|kur|bekle)\w+(?:ecek|acak)(?!sin)\w*|(?:sizi|size|sizinle)(?: \S+)? (?:arar|yazar|doner|ulasir|cevaplar|yanitlar|ilgilenir))\b`,
  '(?:会有|将有|会让|会请|会安排)[^。！？，,]{0,4}(?:同事|工作人员|人工|客服|专员|团队|负责人|专人|人|顾问|经理|店员|技术人员)',
  '(?:同事|工作人员|人工客服|专员|团队|负责人|专人|有人|顾问|经理|店长|老板|主管)[^。！？，,您你]{0,6}(?:会|将)(?!在|送|到|是|有|安装|派送)',
  '(?:同事|工作人员|人工|客服|专员|团队|负责人|专人|有人|顾问|经理|店长|老板|主管|成员|店员|技术人员)[^。！？您你]{0,6}(?:会|将|稍后|马上|很快|尽快)[^。！？]{0,6}(?:回复|联系|答复|跟进|处理|查|确认|联络|告诉|通知|给您|给你|为您|为你|帮您|帮你|接待|接入|接手|核对|继续|打电话)',
].map((p) => new RegExp(p, 'u'));

/** Where the customer is asked: from here on the sentence decides nothing. */
const PEDE_LICENCA = new RegExp(
  String.raw`(?:^|[,，] ?)(?:\S+ )??(?:quer(?:es|em|ia|ias)?|gostaria\w*|prefer(?:e|es|em)|deseja\w*|pretende\w*|autoriza\w*|posso|podemos|devo|would|do you|shall|should|can|could|may|want|is it ok|quier(?:e|es|en)|puedo|te gustaria|le gustaria|prefier\w+|desea\w*|necesitas?|voulez|veux|souhait\w+|puis|dois|aimeri\w+|desirez|prefer(?:ez|es)|est ce que|je peux)\b.*$`,
  'u',
);
/** What is done in the meantime is said, not asked: "could you tell me your name while I call a colleague?" */
const ENQUANTO = /\b(?:enquanto|while|mientras|pendant qu(?:e |'))(.*)$/u;
/** "Before I pass this on, …": that clause has not been done. It ends at the comma, or where we commit. */
const ANTES_DE =
  /^(?:\S+,? ){0,2}?(?:before|antes (?:de|que)|avant (?:de|que|d'|qu'))\b(?:(?! (?:vou|vamos|irei|iremos|i'll|i will|we'll|we will|voy a|vamos a|je vais|nous allons|on va)\b)[^,，])*[,，]? ?/u;
/** What a question says besides asking: "I'll pass it on to a colleague, anything else?" */
const ditoNaPergunta = (f: string): string[] => {
  const antes = PEDE_LICENCA.test(f) ? f.replace(PEDE_LICENCA, '') : f.replace(/(?:^|[,，])[^,，]*$/u, '');
  return [antes.replace(ANTES_DE, ''), f.match(ENQUANTO)?.[1]?.trim() ?? ''];
};

const algumaFrase = (texto: string, padroes: readonly RegExp[]): boolean =>
  frases(texto)
    .flatMap((f) => (ehPergunta(f) ? ditoNaPergunta(f) : [f]))
    .some((f) => f !== '' && !OFERTA.test(f) && !NO_DIA.test(f) && padroes.some((p) => p.test(f)));

/** We hand it over now: only true if somebody was called. */
export const passaAAlguem = (texto: string): boolean => algumaFrase(texto, PASSO_A_ALGUEM);
/** Somebody of the team, not us, will come back to the customer. */
export const alguemVaiResponder = (texto: string): boolean => algumaFrase(texto, ALGUEM_VAI);

// ---- we ourselves --------------------------------------------------------------------------------

const VERIFICAR = {
  pt: ou(
    'verificar', 'confirmar', 'conferir', 'consultar', 'analisar', 'ver(?! nos)', 'olhar', 'checar', 'averiguar', 'apurar', 'perguntar', 'pesquisar',
    'buscar', 'investigar', 'validar', 'rever', 'revisar', 'descobrir', 'esclarecer', 'contacta?r', 'contatar', 'falar', 'saber', 'informar', 'pedir',
    'solicitar', 'levantar', 'obter', 'resolver', 'procurar', 'tratar', 'responder', 'retornar', 'voltar', 'avisar', 'dizer',
    'dar (?:lhe |te )?(?:uma |um |a )?(?:olhada|olhadela|vista de olhos|olho|resposta|retorno|feedback|noticias)', 'espreitar',
  ),
  en: ou(
    'check', 'double check', 'verify', 'confirm', 'look', 'have a look', 'take a look', 'find out', 'see (?:if|whether|what|about|how|when|where|for|to)', 'ask', 'consult',
    'pull', 'investigate', 'enquire', 'inquire', 'review', 'figure', 'make sure', 'reach out', 'request', 'track', 'trace', 'search', 'dig',
    'get (?:back|that|this|you|the (?:answer|info\\w*|details|price|status))', 'come back', 'let you know', 'update you', 'keep you', 'be (?:right |straight )?back',
    'find (?:that|this|it) out', 'reply', 'respond', 'answer', 'notify you', 'inform you', 'follow up',
  ),
  es: ou(
    String.raw`(?:verific|confirm|consult|revis|comprob|mir|averigu|pregunt|busc|investig|cheque|chec|valid|habl|contact|avis|inform|respond|rastre|analiz|asegur|gestion|localiz|solicit|contest)[aei]r\w*`,
    'ver(?:lo|la|los|las)?', String.raw`pedir\w*`, String.raw`decir\w*`, 'enterarme', String.raw`saber\w*`, String.raw`echar\w* un (?:vistazo|ojo)`, 'volver', String.raw`preguntar\w*`,
  ),
  fr: ou(
    'verifier', 'confirmer', 'consulter', 'regarder', 'voir', 'savoir', 'trouver', 'demander', '(?:me |m\')?renseigner', 'chercher', 'interroger', 'examiner', 'controler', 'contacter', 'recontacter',
    "m'(?:en )?assurer", "m'informer", String.raw`jeter un (?:coup d')?oeil`, 'checker', 'repondre', 'revenir', 'informer', 'prevenir', 'tenir', 'dire', 'rechercher', 'faire le point',
  ),
};
const COMPROMISSO = {
  pt: ou('vou', 'vamos', 'irei', 'iremos', 'deix[ae] (?:me|eu)', 'me deix[ae]', 'permita me', 'fico de', 'ficamos de', String.raw`(?:preciso|precisamos)(?: de)?`, 'ten(?:ho|emos) (?:de|que)', 'terei de'),
  en: ou("i'll", 'i will', "i'm going to", 'i am going to', "i'm gonna", "we'll", 'we will', "we're going to", 'we are going to', 'let me(?! (?:know|tell))', 'allow me to', 'i shall', String.raw`(?:i|we) (?:(?!don't|didn't|never|no)\S+ )?(?:need|have|want) to`, 'i must', "i'd need to", "i'd have to", "i'd like to", '^will'),
  es: ou('voy a', 'vamos a', 'dej[ae](?:me|nos)', 'permit[ae]me', 'necesito', 'necesitamos', 'tengo que', 'tenemos que', 'debo', 'debemos'),
  fr: ou('je vais', 'nous allons', 'on va', '(?:laissez|laisse) moi', '(?:permettez|permets) moi de', 'je dois', 'nous devons', 'il (?:me )?faut', "j'ai besoin de", 'je voudrais', "j'aimerais"),
};
/** Asking the customer for their own data is a question, not a promise. */
const DADO_DO_CLIENTE =
  /^(?!.*\b(?:pull|look)(?:ing)? up\b).*\b(?:seu|sua|seus|suas|teu|tua|your|su|sus|tu|votre|vos|ton|ta) (?:\S+ )?(?:nomes?|names?|nombre|moradas?|enderecos?|address|direccion|adresse|e ?mails?|email|correo|telefone|telemovel|phone|telefono|telephone|numero de (?:contribuinte|telefone|telephone|telefono)|nif|cpf|dni|codigo postal|cep|postcode|zip|data de nascimento|date of birth|fecha de nacimiento|dados|datos|details|coordonnees|preferencia|preference|identidade|identity|identidad|identite)\b/;

/** "Já lhe digo", "te confirmo en un momento": saying it is a promise only with a "when" that is not now. */
const DAQUI_A_POUCO = {
  pt: String.raw`(?:ja ja|ja|em breve|brevemente|num (?:instante|instantinho|momento|minuto|segundo)|em (?:um|uns|alguns|poucos|dois|cinco|\d+) (?:instant\w+|moment\w+|minut\w+|segund\w+|horas?)|daqui a \S+|de seguida|em seguida|logo|assim que|dentro de \S+|a seguir|ainda hoje|mais tarde|amanha|rapidamente|quanto antes|depois)`,
  es: String.raw`(?:en (?:un|unos|breve|seguida|cuanto|nada|dos|cinco|\d+)|enseguida|ahora(?: mismo)?|ahorita|ya(?: mismo)?|pronto|luego|mas tarde|dentro de \S+|manana|a la brevedad|al momento|cuando)`,
  fr: String.raw`(?:dans (?:un|une|quelques|la|les|peu|deux|cinq|\d+)|tout de suite|de suite|bientot|rapidement|des que|sous peu|au plus vite|a l'instant|immediatement|demain|plus tard|d'ici (?:peu|\S+)|maintenant)`,
};
const DIZER = {
  pt: String.raw`(?:respondo|digo|informo|aviso|volto|retorno|ligo|dou)`,
  es: String.raw`(?:respondo|digo|informo|aviso|vuelvo|cuento|escribo|comento|contesto)`,
  fr: String.raw`(?:reponds|dis|informe|reviens|tiens|previens|recontacte|donne|rappelle|ecris|reecris)`,
};
const VERIFICO = {
  pt: String.raw`(?:confirmo|verifico|vejo|trato|consulto|esclareco|analiso|confiro|pergunto|procuro|envio|mando|passo|falo)`,
  es: String.raw`(?:confirmo|verifico|veo|miro|reviso|consulto|compruebo|averiguo|pregunto|busco|envio|mando|paso)`,
  fr: String.raw`(?:confirme|verifie|regarde|vois|demande|consulte|cherche|envoie|transmets|controle|occupe|charge)`,
};
const LHE = String.raw`(?:(?:lhe|te|o|a|os|as|vos|isso|voce|le|lo|la|se|les|los|las|eso|esto|vous|ca|cela|le|m'en|en) ){0,3}`;
/** "I see THAT it left" reports. "I'll see IF it left" does not. */
const NAO_RELATA = String.raw`(?! (?:(?:lhe|te|o|a|voce|vos|le|vous|aqui|ici|here) )?(?:que|qu'\S+)\b)`;

const TUSSEN_NL = String.raw`(?:(?!(?:niet|nooit|geen)\b)[\w']+ ){0,6}`;
const VOU_VERIFICAR: readonly RegExp[] = [
  String.raw`\b(?:ik (?:zal|ga|moet)|laat (?:me|mij)) ${TUSSEN_NL}(?:kijken|nakijken|nagaan|navragen|uitzoeken|opzoeken|controleren|bekijken|terugbellen)\b`,
  String.raw`\bik (?:controleer|check|bekijk) (?!niet\b|geen\b)|\bik kijk (?:(?:even )?of\b|even[.!…]*$)`,
  String.raw`\bik (?:(?:kijk|ga) ${TUSSEN_NL}na|zoek ${TUSSEN_NL}(?:op|uit))\b`,
  String.raw`\bik kom (?:hier|daar|er) ${AGORA_NL}op terug\b|\b(?:ik laat|laat ik) (?:het |dit |dat )?(?:u|je) ${AGORA_NL}weten\b(?! dat )`,
  // I will / I need to + check, ask, come back.
  String.raw`\b${COMPROMISSO.pt} ${ate(3)}${VERIFICAR.pt}\b`,
  String.raw`\b${COMPROMISSO.en} ${ate(3)}${VERIFICAR.en}\b`,
  String.raw`\b${COMPROMISSO.es} ${ate(3)}${VERIFICAR.es}\b`,
  String.raw`\b(?:dej[ae]|permit[ae](?:me)?) que ${ate(2)}(?:verifique|confirme|consulte|revise|compruebe|mire|averigue|pregunte|vea|busque)\b`,
  String.raw`\b${COMPROMISSO.fr} ${ate(3)}${VERIFICAR.fr}\b`,
  String.raw`\b(?:il faut que|laissez) je ${ate(2)}(?:verifie|regarde|voie|demande|confirme|consulte)\b`,
  // "Let me…" and any verb that is not one of telling the customer something now.
  String.raw`\blet me (?:just |quickly |first )?(?!(?:just|quickly|first|know|tell|explain|share|introduce|show|say|be|send|give|have|help|start|clarify|recommend|suggest|assure|remind|offer|congratulate|thank)\b)[a-z]+`,
  String.raw`\bdeix[ae] (?:me|eu) (?:so |ja |primeiro )?(?!(?:explicar|dizer|mostrar|apresentar|ajudar|enviar|mandar|dar|sugerir|recomendar|lembrar|contar|agradecer)\b)[a-z]+[aeio]r\b`,
  String.raw`\b(?:dej[ae]me|permit[ae]me) (?!(?:explic|dec|mostr|present|ayud|envi|mand|dar|suger|recomend|record|cont|agradec)[a-z]*)[a-z]+[aei]r(?:l[oae]s?)?\b`,
  String.raw`\blaissez moi (?:d'abord |juste )?(?!(?:expliquer|dire|montrer|presenter|aider|envoyer|donner|proposer|recommander|rappeler|remercier)\b)[a-z]+(?:er|ir|re)\b`,
  String.raw`\b(?:(?:estou|estamos|ando) a procura|je suis a la recherche|working on (?:it|this|that)|(?:trabalhando|a trabalhar) n(?:isso|isto)|trabajando en (?:ello|eso|esto)|(?:be )?back (?:in (?:a|one|two|five|\d+) \S+|shortly|soon))\b`,
  // An answer is what I will bring.
  String.raw`\b(?:dou|damos|darei|daremos|terei|teremos|trago|trarei|doy|dare|daremos|tendre|tendremos|traigo|je (?:vous |te )?(?:donne|donnerai|apporte)|(?:i'll|i will|we'll|we will) (?:have|bring|give)) (?:\S+ ){0,3}?(?:respostas?|retorno|noticias|respuestas?|reponses?|nouvelles|retour|answers?|updates?|news)\b`,
  // I am trying to.
  String.raw`\b(?:(?:estou|estamos) (?:\S+ )?(?:a tentar|tentando|(?:a )?(?:acabar|terminar|acabando|terminando) de)|(?:vou|vamos) (?:\S+ )?tentar|(?:i'll|i will|we'll|let me) (?:\S+ )?try|voy a (?:intentar|tratar de)|je vais (?:essayer|tenter)|je (?:termine|finis) de|(?:i'm|i am|we're|we are) (?:\S+ )?(?:trying to|finishing|about to)|(?:estoy|estamos) (?:\S+ )?(?:intentando|tratando de|terminando de|acabando de)|j'essaie de|nous essayons de)\b`,
  // I am checking.
  String.raw`\b(?:estou|estamos|to|tamo) ${ate(2)}(?:a )?(?:verifica|confirma|confer|consulta|ve|analisa|checa|averigua|procura|trata|fala|pergunta|pedi|busca|olha|pesquisa)(?:r|ri|ndo|rindo)\b${NAO_RELATA}`,
  String.raw`^(?:\S+,? ){0,2}?(?:a (?:verificar|confirmar|consultar|analisar|procurar)|verificando|confirmando|consultando|conferindo|checando|procurando|buscando|analisando|comprobando|revisando|averiguando)\b${NAO_RELATA}`,
  String.raw`(?:^(?:\S+,? ){0,2}?|\b(?:i'm|i am|we're|we are) (?:just |now |currently |still |already )*)(?:checking(?! in\b)|double checking|verifying|confirming(?! your\b)|looking(?= (?:into|up|at|for|that|this|it)\b|$|[.,!…])|finding out|asking|pulling|investigating|reviewing|tracking|getting (?:that|this|back)|searching)\b(?! that (?:you|the|your|it|we|there|this|our|i|everything|all)\b)`,
  String.raw`\b(?:estoy|estamos) ${ate(1)}(?:verificando|confirmando|consultando|revisando|comprobando|mirando|viendo|averiguando|preguntando|buscando|chequeando|checando|gestionando)\b${NAO_RELATA}`,
  String.raw`\b(?:je suis|nous sommes|on est) ${ate(2)}en train de ${ate(2)}${VERIFICAR.fr}\b`,
  // Said straight, in the first person: "consulto e já lhe digo", "je me renseigne".
  String.raw`(?:^|, |\b(?:e|y|eu|yo|ja|ahora|primero|primeiro) )(?:lo |la |le |te |se lo )?(?:verifico|consulto|averiguo|investigo|reviso|compruebo|indago|apuro|miro|chequeo|checo)\b${NAO_RELATA}`,
  String.raw`\bje (?:le |la |les |vous |te |m'|me |l')*(?:verifie|regarde|renseigne|consulte|cherche|controle|recherche|jette un (?:coup d')?oeil)\b${NAO_RELATA}`,
  // "… and I'll tell you": whatever comes first is what is still to be done.
  String.raw`\b(?:e|y|et) (?:ja |ya |logo |luego |depois |despues |je )?(?:(?:te|le|lhe|os|les|vous) (?:digo|cuento|conto|aviso|confirmo|escribo|escrevo|informo|respondo|comento|retorno|dis|confirme|reponds|previens|informe|recontacte|rappelle)|(?:digo|aviso|confirmo|informo|respondo) (?:te|lhe|o|a))\b(?! que\b)`,
  // I'll tell you, soon.
  String.raw`\b${DIZER.pt} ${LHE}(?:\S+ )?${DAQUI_A_POUCO.pt}\b`,
  String.raw`\b${DAQUI_A_POUCO.pt} ${LHE}(?:${DIZER.pt}|${VERIFICO.pt})\b${NAO_RELATA}`,
  String.raw`\b${VERIFICO.pt} ${LHE}${DAQUI_A_POUCO.pt}\b`,
  String.raw`\b${DIZER.es} ${LHE}(?:\S+ )?${DAQUI_A_POUCO.es}\b`,
  String.raw`\b${DAQUI_A_POUCO.es} ${LHE}(?:${DIZER.es}|${VERIFICO.es})\b${NAO_RELATA}`,
  String.raw`\b${VERIFICO.es} ${LHE}${DAQUI_A_POUCO.es}\b`,
  String.raw`\bje ${LHE}${DIZER.fr} ${LHE}(?:au courant |informe\S* )?${DAQUI_A_POUCO.fr}\b`,
  String.raw`\bje ${LHE}(?:m')?${VERIFICO.fr} ${LHE}${DAQUI_A_POUCO.fr}\b`,
  String.raw`\b${DAQUI_A_POUCO.fr},? je ${LHE}(?:${DIZER.fr}|${VERIFICO.fr})\b${NAO_RELATA}`,
  // Whatever I will do, "shortly".
  String.raw`\b(?:i'll|i will|we'll|we will)\b(?! (?:see|meet) you).*\b(?:shortly|soon|in a (?:moment|minute|bit|few|sec\w*)|in (?:a few|\d+|two|five) minutes|later today|right away)\b`,
  String.raw`\bje (?:vous |te |le |la |les )*(?!vois\b)[a-z]+ ${ate(5)}(?:dans (?:un instant|un moment|quelques (?:minutes|instants)|\d+ minutes)|des qu'il y a)\b`,
  String.raw`\b(?:birazdan|az sonra|hemen|en kisa (?:surede|zamanda)) (?:\S+ ){0,5}?\S+(?:acagim|ecegim|acagiz|ecegiz)\b`,
  // As soon as I know, I'll tell you. In this order or the other.
  String.raw`\b(?:assim que|logo que|mal|quando|depois de|apos) ${ate(3)}(?:tiver|tivermos|souber|soubermos|conseguir|conseguirmos|receber|recebermos|houver|obtiver|confirmar|confirmarmos|saiba|tenha|disserem|responderem|confirmarem)\b.*\b(?:avis|dig|inform|confirm|respond|retorn|volt|entr|envi|mand|fal|lig|comunic|dou|damos|dizemos|escrev)\w*\b`,
  String.raw`\b(?:avis|dig|inform|confirm|respond|retorn|volt|comunic|dou|damos|escrev)\w* ${ate(3)}(?:assim que|logo que|mal|quando) \S+`,
  String.raw`\b(?:en cuanto|cuando|apenas|tan pronto(?: como)?|una vez que) ${ate(3)}(?:tenga|tengamos|sepa|sepamos|reciba|recibamos|consiga|averigue|confirme|confirmen|haya|pueda|digan|respondan)\b.*\b(?:avis|dig|dec|inform|confirm|respond|volv|vuelv|envi|mand|comunic|escrib|contact|cuent)\w*\b`,
  String.raw`\b(?:des que|aussitot que|quand|une fois que|lorsque) (?:j'ai|j'aurai|je sais|je saurai|j'en|je l'ai|nous avons|nous aurons|j'obtiens|je recois|on me|c'est (?:confirme|verifie))\b.*\bje\b`,
  String.raw`\b(?:(?:des que|aussitot que) (?:je |j'|nous |on )|quand (?:j'(?:ai|aurai)|je (?:sais|saurai)))`,
  String.raw`\b(?:i'll|i will|we'll|we will)\b.*\b(?:as soon as|once|when) there(?:'s| is| are)\b`,
  String.raw`\b(?:as soon as|once|when) (?:i|we)(?:'ve)? (?:hear|know|find|check|checked|confirm|can|(?:have|get|got) (?:it|the|an?|that|more|news|any|confirmation))\b`,
  // The future of the first person, and "I'll keep you posted".
  String.raw`\b(?:responderei|confirmarei|informarei|avisarei|direi|verificarei|voltarei|retornarei|consultarei|perguntarei|darei|confirmare|informare|avisare|respondere|dire|verificare|consultare|preguntare|revisare|contactare|volvere|escribire)\b${NAO_RELATA}`,
  String.raw`\bje (?:vous |te |le |la |l'|en |reviendrai )*(?:repondrai|confirmerai|informerai|dirai|reviendrai|verifierai|tiendrai|previendrai|demanderai|contacterai|recontacterai|regarderai)\b${NAO_RELATA}`,
  String.raw`\b(?:aviso (?:o|a|voce|te|lhe)|(?:te|lhe|le|os) aviso|(?:le|te) digo algo)\b(?! (?:de )?que\b)`,
  String.raw`\bje (?:reviens vers|vous recontacte|te recontacte|vous rappelle|te rappelle|vous tiens|te tiens)\b`,
  String.raw`\b(?:be right back|get back to you|volto ja)\b`,
  // Turkish: the verb closes the sentence, in the first person of the present, the future or the wish.
  String.raw`\b(?:kontrol|teyit|arastir|incel|bak|sor|danis|ogren|dogrul|haber|bilgi|geri|don|yanitl|cevap|bildir|ilet|ilgilen|netlestir|takip|sorgul|yaz)\w*(?: (?:ed|et|ver|don|al|sagla)\w*)?(?:iyorum|uyorum|iyoruz|uyoruz|acagim|ecegim|acagiz|ecegiz|ayim|eyim|alim|elim|arim|erim|ariz|eriz|irim|iriz|urum|uruz|m[ae]m (?:lazim|gerek\w*))\b|\bariyorum\b|(?:ogren|anla|bul|coz)\w* calisa[cg]\w+\b|\bcevabi (?:\S+ ){0,3}verece[gk]\w+\b`,
  // Chinese: we, or a "right away", and a verb of checking or telling that did not happen yet.
  '(?:我|我们|这边|这就|马上|立刻|现在|正在|(?<![您你])稍后|晚点|晚些|待会儿?|一会儿?)(?![^。！？，,]{0,4}(?:需要|请|麻烦)[您你])[^。！？，,]{0,10}(?:查|确认|核实|核对|问|了解|咨询|看看|看一下|检查|跟进|回复|答复|告诉|通知|联系)(?![^。！？，,]{0,4}[了过])(?!到|好|是|清楚)',
  '需要(?:查|核实|核对|问一)',
  '(?<![您你])稍后[^。！？，,您你]{0,3}[给向][您你][^。！？，,]{0,3}(?:报价|答案|结果)',
  '有(?:了)?(?:消息|结果|进展|答复|回复)[^。！？]{0,14}(?:告诉|通知|回复|联系)',
].map((p) => new RegExp(p, 'u'));
/** A Chinese verb that already happened, or a bare "I confirm": a report. */
const CHINES_JA_FEITO = /(?:已经|已|查|确认|核实|核对|问|检查)(?:过|到|好|清楚)?了|^我(?:们)?(?:确认|了解)/;

/** "One moment", "hold on": said alone or before the reason, never "it takes a minute" or "a good moment to". */
const UM_MOMENTO = new RegExp(
  [
    String.raw`^(?:even geduld|(?:(?:even )?een moment|(?:een )?(?:momentje|ogenblik(?:je)?))(?: geduld)?|wacht (?:u )?even)(?=$|[.,!…]| (?:alstublieft|alsjeblieft))`,
    String.raw`^(?:(?!(?:prend|leva|demora|tarda|dura|takes?|lasts?|em|in|within|dentro|cada|every|each|chaque|todos?|por|per|par)\b)[^\s,.!…]+,? ){0,3}?(?:(?:so|solo|just|juste|only|apenas|dame|deme|me da|da me|de me|give me|donnez moi) )?(?:um|uns|un|unos|une|one|a|bir|birkac|quelques|dois|two|dos|deux|five|cinco) (?:(?:petit|pequeno|pequeno|quick|couple of|momento|short) )?(?:momento|momentinho|momentito|instante|instantinho|instants?|minutos?|minutinhos?|minutito|segundos?|segundinhos?|segundito|segs?|bocadinho|bocado|pouquinho|moments?|minutes?|mins?|seconds?|secs?|secondes?|dakika|saniye|dk|sn|an)(?=$| ?[.,!…]| (?:por favor|please|por fa|s'il|svp|lutfen|bekle|que (?:eu |ja |vou |te |le |lo |ya |voy |je )|enquanto|while|mientras|pendant|le temps|para eu|and (?:i|let)|e (?:ja|eu|vou)|y (?:te|le|lo|ya)|et je|vou|ja|i'll|let me|i'm|voy|je|isterim|rica))`,
    // "Give me a second to…", with whatever comes after it.
    String.raw`\b(?:give me|dame|deme|da me|de me|me da|me de|donnez moi|donne moi|laissez moi|allow me|permita me|permit[ae]me|bana|(?:i|we)(?:'ll)? (?:just )?need|preciso (?:so )?de|precisamos de|necesit(?:o|amos)|besoin de|il me faut)(?: (?:so|solo|just|juste|only|apenas))?(?: (?:um|uns|un|unos|une|a|one|bir|birkac|quelques|another|two|dois|dos|deux|five|cinco))?(?: (?:couple of|few|petite?|quick|pequeno))? (?:moment\w*|instant\w*|minut\w*|segund\w*|seconds?|secs?|mins?|secondes?|bocad\w+|dakika|saniye|tiempo|tempo|temps|time)\b`,
    String.raw`\bbirkac dakika\w* ihtiyac`,
    String.raw`(?:^|[,.] |\b(?:e|and|y|et|ok|entao|please|por favor|lutfen|merci de|just) )(?:aguarde|aguarda|espere|espera|esper[ae]me|pera|perai|hold(?: on| the line)?|hang on|bear with (?:me|us)|wait|patientez|patienter|attendez|attends|bekleyin|bekleyiniz)\b(?=$| ?[.,!…]| (?:um|uns|un|une|a|one|quelques|so|solo|just|por favor|please|s'il|svp|lutfen|que (?:ja|eu|vou|te|le|lo|ya|voy)|enquanto|while|mientras|pendant|na linha|en linea|en ligne|for (?:a|me)|here))`,
    String.raw`\b(?:que|de|d') ?(?:aguarde|espere|esperes|aguardes|patienter|attendre|patientiez) (?:um|uns|un|unos|unas|une|quelques)\b`,
    String.raw`\bne quittez pas\b|\bbiraz (?:bekle|beklet)|\bhatta kal|稍等|稍候|马上(?:就)?(?:回来|来)|正在处理|(?:在|正在)找|等一下|等一等|等等我|请等|等我|需要(?:一|几)(?:分钟|点时间)|等(?:一|几)(?:分钟|会儿?|秒)|给我(?:一|几)`,
  ].join('|'),
  'u',
);
/** "Can you give me a minute?" */
const PEDE_UM_MOMENTO =
  /\b(?:aguardar|esperar|wait|hold|give me|bear|me das?|dar me|darme|patienter|attendre|bekle\w*)\b.*\b(?:moment\w*|instant\w*|minut\w*|segund\w*|second\w*|sec|dakika|saniye|bocad\w*|pouco|biraz)\b/;

/** The same sentence already tells the result: "I'm looking at your order and it left yesterday". */
const JA_DIZ_O_RESULTADO =
  /(?:,| (?:e|mas|and|but|y|pero|et|mais|ve|ama)) (?:(?!(?:se|si|if|whether|que|that|when|quando|cuando|quand|assim|como|how)\b)[^\s,]+ ){0,3}?(?:esta|estao|temos|ha|saiu|sairam|foi|foram|custa|custam|chega|chegou|seguiu|consta|fica|ficam|it's|it is|it was|it has|it left|it costs|they are|we have|there (?:is|are)|hay|tenemos|salio|llego|cuesta|queda|quedan|il y a|nous avons|c'est|il est|elle est|il reste)\b/;
/** What follows a promise without answering: thanks, patience, how long it takes, an open door. */
const NAO_RESPONDE =
  /\b(?:obrigad[oa]|agradec\w+|desculp\w+|lamento|paciencia|thank\w*|thanks|patience|sorry|apolog\w+|gracias|disculp\w+|perdon\w*|merci|desole\w*|excus\w+|tesekkur\w*|ozur|leva|demora|costuma|takes?|won't take|tarda|suele|prend(?:ra)?|surer|surmez|surecek|qualquer (?:coisa|duvida)|disposicao|n'hesitez|si necesitas|if you need)\b|谢谢|感谢|抱歉|不好意思|耐心/;
/** "From here I can't see orders": why, not what. */
const NAO_CONSIGO =
  /\b(?:nao (?:consigo|tenho|posso|sei)|(?:can't|cannot|can not|don't have|don't know|do not have)|no (?:puedo|tengo|se)|(?:ne|n')\S* ?(?:peux|ai|sais|pouvons|avons) pas|(?:goremiyorum|bilmiyorum|erisemiyorum))\b|(?:看不到|无法|不知道|查不到)/;

const prometeVerificar = (f: string): boolean => {
  if (ehPergunta(f)) return PEDE_UM_MOMENTO.test(f) || /\b(?:kunt u|kun je|wilt u) even wachten\b/.test(f);
  if (OFERTA.test(f) || /\bals (?:u|je) (?:dat )?wilt?\b/.test(f)) return false;
  if (UM_MOMENTO.test(f)) return true;
  if (DADO_DO_CLIENTE.test(f) || JA_DIZ_O_RESULTADO.test(f) || CHINES_JA_FEITO.test(f) || /\ben (?:ik )?zie dat\b/.test(f)) return false;
  return VOU_VERIFICAR.some((p) => p.test(f));
};

/**
 * We said that we would check or come back, and the message stops there. What comes after the promise
 * and is not thanks, an apology or how long it takes is the answer: "let me check… yes, we have it".
 */
export function ficaPorVerificar(texto: string): boolean {
  const fs = frases(texto);
  const ultima = fs.findLastIndex(prometeVerificar);
  return ultima >= 0 && fs.slice(ultima + 1).every((f) => NAO_RESPONDE.test(f) || NAO_CONSIGO.test(f) || CORTESIA_NL.test(f));
}

const CORTESIA_NL = /^(?:alstublieft|alsjeblieft|(?:bedankt|dank u) voor uw geduld)[.!]*$/;
const CORTESIA =
  /^(?:(?:ola|oi|bom dia|boa (?:tarde|noite)|certo|claro|perfeito|ok(?:ay)?|por favor|se faz favor|(?:muito )?obrigad[oa]|desculp\w+(?: a (?:espera|demora))?|hi|hello|sure|please|thank you|thanks|sorry|hola|vale|gracias|bonjour|bien sur|s'il (?:vous|te) plait|merci|merhaba|tamam|lutfen|tesekkurler)(?: \p{L}+)?|您好|你好|好的|请|谢谢)[.!。！]*$/u;
const oracoes = (texto: string): string[] => frases(texto).flatMap((f) => f.split(/[,，]\s*/)).filter((o) => o !== '');
/**
 * Nothing in the message but a request to wait, and courtesy: what the model wrote before it is not an
 * old draft. In doubt it says something.
 */
export const soPedeEspera = (texto: string): boolean => {
  const partes = oracoes(texto);
  return partes.some(prometeVerificar) && partes.every((o) => !/\p{N}/u.test(o) && (prometeVerificar(o) || CORTESIA.test(o) || CORTESIA_NL.test(o)));
};
