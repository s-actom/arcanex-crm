/**
 * Regex + heuristics used by the handoff orchestrator (EPIC-06 wave 3).
 *
 * G1 — pedido humano explícito (PT-BR).
 * G4 — menção a termos jurídicos / regulatórios.
 * UNCERTAINTY — frases que sinalizam que o bot não tem confiança na resposta.
 *
 * Estes são heurísticos puros (regex / string matching). Mudanças aqui
 * impactam diretamente a taxa de handoff — toque com testes.
 */

export const G1_REGEX =
  /\b(quero|preciso|posso)\s+(falar|conversar|atendimento|atendente|humano|pessoa|gente|alguem|alguém|operador|gerente)\b|\b(humano|atendente|operador)\s+por\s+favor\b|\bsai\s+do\s+bot\b|\bnão\s+(quero|gosto)\s+(de\s+)?(robô|bot|automatic\w*)\b/i;

export const G4_LEGAL_REGEX =
  /\b(procon|advogad\w*|processar\b|processo\s+judicial|justiça|juiz\w*|reclame\s*aqui|denuncia\w*|denúncia\w*|acionar\s+a\s+justiça|órgão\s+regulador|defensoria|ministério\s+público)\b/i;

/** "podem processar o meu pedido?" asks us to process an order; "vou processar" never does. */
export const PROCESS_AN_ORDER =
  /\b(?:pode|podem|consegue|conseguem|da para|dá para)\s+processar\s+(?:(?:o|a|os|as)\s+)?(?:(?:meu|minha|seu|sua|este|esta|esse|essa)\s+)?(?:pedido|pagamento|encomenda|compra|reembolso|troca|devolu[^\s?!.,]+|boleto|estorno|cancelamento)s?\b/giu;

/**
 * The two gates above cover Brazilian Portuguese. What follows adds the other languages the
 * product serves (and the European Portuguese gaps).
 *
 * A request is a grammar, not a list of sentences: an intent, transfer or contact verb plus a
 * human target (a role), or a clause that is nothing but the target. Each clause is read on its
 * own, and a negation right before a match cancels it. Indirect wording is left to the model,
 * which has the `request_human_handoff` tool.
 *
 * Cost: the text is capped and runs of white space collapse to one space before any pattern,
 * and no pattern repeats a group without a bound.
 */
const MAX_SCANNED = 4_000;

export function normalizeForMatch(text: string): string {
  const capped =
    text.length > MAX_SCANNED
      ? `${text.slice(0, MAX_SCANNED / 2)}\n${text.slice(-MAX_SCANNED / 2)}`
      : text;
  return capped
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .replace(/\u2019/gu, "'")
    .replace(/[^\S\n]+/gu, " ")
    .replace(/ ?\n[ \n]*/gu, "\n");
}

/** A refusal right before the match, with only filler words in between. */
const NEGATION =
  /(?:\b(?:nao|nem|nunca|jamais|tampouco|sem|not|never|don't|dont|doesn't|no|tampoco|sin|ne|n'ai|n'est|pas|sans)|n't|^ ?do)(?: (?:pas|plus|jamais|preciso|precisa|necessito|quero|vou|de|e|ter|need|want|to|think|i|asking|wanna|necesito|quiero|hace|falta|besoin|je|veux|souhaite|necessario)){0,5} ?$/u;
const NEGATION_ZH = /(?:不(?:要|用|想|需|是|必)|别|別|无需|無需|没有?必要?|沒有?必要?)[^]{0,4}$/u;

/** True when `pattern` matches somewhere in `clause` without a refusal in front of it. */
export function matchesUnrefused(pattern: RegExp, clause: string): boolean {
  const all = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  for (const match of clause.matchAll(all)) {
    const before = clause.slice(Math.max(0, match.index - 48), match.index);
    const head = before.slice(Math.max(0, before.search(/[^.!?,;:\n。！？；，]*$/u)));
    if (!NEGATION.test(head) && !NEGATION_ZH.test(head)) return true;
  }
  return false;
}

const alt = (...parts: string[]) => `(?:${parts.join("|")})`;
const re = (...parts: string[]) => new RegExp(parts.join(""), "u");
const START = String.raw`^\W*(?:\d{1,2}\W+)?(?:(?:oi|ola|please|hi|hello|hey|hola|bonjour|por favor|s'il vous plait|svp) ?,? ?)?`;
/** The clause ends here, give or take politeness and urgency. */
const END = String.raw`(?=(?: (?:por favor|se faz favor|pf|pfv|agora|urgente|ja|ai|aqui|please|now|ahora|svp|s'il vous plait|s'il te plait))* ?$)`;
/** What follows the target and shows it is not someone at this company. */
const NOT_OURS = String.raw`(?! (?:(?:la )?(?:em|en) (?:casa|minha|meu|mi)\b|de (?!verdad|verdade|soporte|suporte|apoio|atencion|ventas|vendas|la (?:tienda|empresa|loja))|at (?:home|work)\b|in my\b|from my\b|antes\b|contable|inmobiliari|who (?!can\b|could\b|will\b|is able)|that (?!can\b|could\b|will\b)|qui (?!peut|puisse|pourra|s'occupe)))`;

// Portuguese
const PT_ROLE = alt("atendente", "operadora?", "humano", "ser humano", "pessoa", "colega", "funcionari[oa]", "assistente humano", "assistente", "comercial", "vendedora?", "consultora?", "representante", "responsavel", "gerente", "supervisora?", "encarregad[oa]", "gestora?", "don[oa]", "apoio ao cliente", "suporte", String.raw`alguem(?= (?:por favor|agora)| d[aoe] (?:equipa|equipe|loja|empresa|apoio|suporte)| ?$)`);
const PT_DET = String.raw`(?:(?:um|uma|o|a|os|as|algum|alguma) )?`;
const PT_INTENT = String.raw`\b(?:quero|queria|qro|gostava de|gostaria de|preciso(?: de)?|posso|podia|pretendo|desejo|da pra|da para|tem como|sera que posso) `;
const PT_CONTACT = String.raw`(?:(?:falar|conversar) (?:com|c|co)|ser atendid[oa] por|atendimento com) `;
const PT_TRANSFER = alt(
  "me (?:passa|passe|transfere|transfira|encaminha|encaminhe|coloca|coloque|liga|ligue)",
  "(?:passa|passe|passem|transfira|transfiram|encaminhe|encaminhem|ligue|liguem|chame|coloque)-me",
  "(?:passar|ligar|transferir|encaminhar)-me",
);
const PT_TO = String.raw` (?:(?:em contato|em contacto) )?(?:(?:a|ao|para|pra|pro|com) )?`;

// English
const EN_TARGET = String.raw`(?:(?:a|an|the|some|your|one of your) )?(?:(?:real|live|actual) )?(?:member of (?:staff|the team|your team)|customer (?:service|support)|(?:support|sales) (?:agent|team|person)|(?:live|human) (?:agent|support)|human(?: being)?|person|agent|representative|operator|someone|somebody|somone|manager|supervisor|owner|staff)\b`;
const EN_INTENT = String.raw`(?:\b(?:i (?:want|need|wish|would like|would prefer)|i wanna|i'd (?:like|rather|prefer)|can i|could i|may i|let me) (?:to )?|${START})`;

// Spanish
const ES_TARGET = String.raw`(?:(?:un|una|el|la|algun|alguna) )?(?:persona|ser humano|humano|agente|asesora?|ejecutiv[oa]|representante|operadora?|alguien|encargad[oa]|gerente|supervisora?|vendedora?|responsable|duen[oa]|jefe|servicio al cliente|atencion al cliente|soporte)\b`;
const ES_INTENT = String.raw`(?:\b(?:quiero|kiero|quisiera|necesito|puedo|podria|deseo|prefiero|me gustaria) |${START})`;
const ES_TRANSFER = alt(
  "(?:pasa|pase|pasen|comunica|comunique|comuniquen|transfiere|transfiera|deriva|derive|ponga|pongan)(?:me|nos)",
  "me (?:(?:puede[ns]?|podria[ns]?) )?(?:pasas?|pasar|comunicas?|comunicar|transfieres?|transferir|derivas?|derivar)",
);

// French
const FR_NOUN = String.raw`(?:(?:vraie? )?(?:etre humain|humaine?|personne|conseill(?:er|ere)|agent(?! immobilier)|responsable|operat(?:eur|rice)|vendeur|vendeuse|commercial(?:e)?|gerant|directeur|patron)\b)`;
const FR_TARGET = String.raw`(?:(?:quelqu'un|qqn)\b|(?:(?:un|une|le|la|votre|au) )?${FR_NOUN})`;
const FR_INTENT = String.raw`(?:\b(?:je veux|jveux|je voudrais|je souhaite(?:rais)?|je peux|je desire|j'aimerais|puis-je|pourrais-je|on peut|pouvez-vous|besoin de) |${START})`;

// Turkish (the dotless i survives the normalisation)
const TR_TARGET = String.raw`(?:insan[a-zı]{0,5}|temsilci[a-zı]{0,7}|yetkili(?: biri(?:si)?)?[a-zı]{0,4}|operator[a-zı]{0,3}|yonetici[a-zı]{0,4}|mudur[a-zı]{0,4}|(?:gercek )?biri(?:si)?(?:yle|ne)|musteri hizmetleri[a-zı]{0,3}|canl[ıi] destek[a-zı]{0,3})`;
const TR_WANT = String.raw`(?:ist(?:iyorum|erim|iyom|iyoruz)(?![a-zı])|[ae]bilir miyim)`;

// Chinese: the verb, up to three small words, then the person.
const ZH_TARGET = String.raw`(?:真人(?!实拍|實拍|照|图|圖)|人工(?:客服|服务|服務|帮助|幫助)|人工(?=$|聊|说|說|讲|講|谈|談|台)|客服|经理|經理|负责人|負責人|店长|店長|老板|老闆)`;

export const HUMAN_REQUEST_PATTERNS: readonly RegExp[] = [
  // Portuguese
  re(PT_INTENT, PT_CONTACT, PT_DET, PT_ROLE, NOT_OURS),
  re(START, PT_CONTACT, PT_DET, PT_ROLE, NOT_OURS),
  re(String.raw`\b`, PT_TRANSFER, PT_TO, PT_DET, PT_ROLE, NOT_OURS),
  re(String.raw`\b(?:quero|queria|preciso(?: de)?|cade) (?:(?:um|uma|o|a) )?(?:atendente|humano|operadora?|gerente|supervisora?)\b`, END),
  // "chama o gerente" alone is left to the model and to the organization's own keywords.
  re(String.raw`\b(?:chama|chame) (?:(?:um|uma|o|a) )?(?:atendente|humano|operadora?)\b`, END),
  re(START, String.raw`(?:atendente|humano|operadora?)(?: (?:por favor|pf|pfv|agora|urgente))+ ?$`),
  /\b(?:atendente|humano|pessoa) (?:de verdade|a serio)\b/u,

  // English
  re(EN_INTENT, String.raw`(?:talk|speak|chat) (?:to|with) `, EN_TARGET, NOT_OURS),
  re(String.raw`\b(?:transfer|connect|put|pass|redirect|forward|escalate) me (?:over |through )?(?:to|with) `, EN_TARGET, NOT_OURS),
  re(String.raw`\b(?:i (?:want|need)|give me|get me) (?:a|an) (?:(?:real|live) (?:human|person|agent)|human (?:agent|being)|human|representative|supervisor|manager)\b`, END),
  re(START, String.raw`(?:(?:(?:a|an) )?(?:(?:real|live) (?:person|human|agent|support)|human (?:agent|support))|(?:human|agent)(?=\W+please)|(?:representative|operator))`, END),
  /\b(?:is|are) there (?:a |an |any )?(?:real )?(?:human|person|someone)\b[^.?!]{0,12}\b(?:talk|speak|chat) (?:to|with)\b/u,
  /\bcan (?:someone|somebody) call me\b/u,

  // Spanish
  re(ES_INTENT, String.raw`(?:hablar|ablar|chatear|conversar|comunicarme) con `, ES_TARGET, NOT_OURS),
  re(String.raw`\b`, ES_TRANSFER, String.raw` (?:con|a) `, ES_TARGET, NOT_OURS),
  re(String.raw`\b(?:quiero|necesito) (?:(?:un|una) )?(?:asesora?|agente(?: humano)?|humano|representante|persona real)\b`, END),
  re(START, String.raw`(?:asesora?|agente|humano|atencion al cliente)(?: (?:por favor|ahora|urgente))+ ?$`),
  /\bque me atienda (?:una persona|un humano|alguien)\b|\bhay (?:algun|alguna) (?:humano|persona) que me atienda\b/u,

  // French
  re(FR_INTENT, String.raw`(?:parler (?:a |avec |au |aux )|etre mise? en (?:relation|contact) avec |me passer )`, FR_TARGET, NOT_OURS),
  re(String.raw`\b(?:passez|transferez)[- ]moi (?:(?:a|avec) )?(?:un|une|le|la) `, FR_NOUN),
  re(String.raw`\bmettez[- ]moi en (?:relation|contact) avec (?:un|une|le|la) `, FR_NOUN),
  re(String.raw`\b(?:je veux|je voudrais|il me faut) (?:un|une) (?:conseill(?:er|ere)|vraie? (?:humaine?|personne))\b`, END),
  re(START, String.raw`(?:un|une) (?:conseill(?:er|ere)|humaine?)(?=,? (?:s'il vous plait|svp))`),
  re(START, String.raw`live support`, END),

  // Turkish
  re(TR_TARGET, String.raw`(?: ile)? (?:gorus|konus)(?:(?:m[ae]k )?`, TR_WANT, ")"),
  re(String.raw`(?:insan[ae]|temsilci(?:ye|nize|sine)|yetkiliye|operatore|biri(?:si)?ne) (?:bagla|aktar)(?:y[ıi]n|r m[ıi][a-zı]{0,6}|n(?:(?:mak )?`, TR_WANT, String.raw`)?)?(?![a-zı])`),
  re(String.raw`(?:temsilci(?:si)?|yetkili|operator|canl[ıi] destek) `, TR_WANT),
  re(START, "canl[ıi] destek", END),

  // Chinese
  re(String.raw`(?:要|想|找|叫|转|轉|接|请|請|给我|給我|帮我|幫我|可以|能不能|能否|跟|和)(?:找|跟|和|与|與|联系|聯繫|转|轉|接|到|你们的?|你們的?|一?[个個位]){0,3}`, ZH_TARGET),
  /(?:转|轉)(?:接|到){0,2}(?:人工(?!智能)|真人)/u,
  /^(?:有)?(?:人工客服|真人客服|人工服务|人工服務)(?:在)?[吗嗎么]?$/u,
  /^(?:有(?:真人|人工)(?:在)?[吗嗎么]?|(?:真人|人工)(?:在)?[吗嗎么])$/u,
];

/** True when the message asks for a person in one of the served languages. */
export function asksForPerson(text: string): boolean {
  return normalizeForMatch(text)
    .split(/[.!?;,:\n。！？；，、…]+| \/ /u)
    .some((clause) => {
      const trimmed = clause.trim();
      return trimmed !== "" && HUMAN_REQUEST_PATTERNS.some((p) => matchesUnrefused(p, trimmed));
    });
}

export const LEGAL_PATTERNS: readonly RegExp[] = [
  // Portuguese (Portugal)
  /\blivro de reclamacoes\b|\bjulgados? de paz\b|\bacao judicial\b|\bvia judicial\b/u,
  /\b(?:ir|vou|vamos|levar|levo|avancar|recorrer|seguir)[a-z -]{0,20} (?:a|ao|para o|em) tribunal\b|\b(?:vemo-nos|nos vemos) (?:no|em) tribunal\b/u,
  /\b(?:apresentar|fazer|formalizar|registar|registrar|avancar com) (?:uma )?(?:queixa\b|participacao (?:a|na) (?:policia|gnr|psp|asae|ministerio))/u,
  /\b(?:queix|reclam|denunci|contact)[a-z-]{0,8}(?: me)? (?:a|na|da|para a) (?:deco|asae|anacom|cnpd)\b/u,

  // English
  /\b(?:lawyers?|attorneys?|solicitors?|lawsuit|litigation|ombudsman|trading standards|better business bureau|consumer protection)\b/u,
  /\b(?:legal action|small claims|formal complaint|(?:take|taking|see) (?:you|this) (?:to|in) court|go(?:ing)? to court|(?:will|going to|gonna|i'll|we'll) sue (?:you|them|your (?:company|store|shop|business))|suing (?:you|them|your))\b/u,

  // Spanish
  /\b(?:abogad[oa]s?|juzgados?|profeco|indecopi|sernac|defensa del consumidor|(?:libro|hoja)s? de reclamaciones|(?:acciones|medidas) legales|demanda judicial)\b/u,
  /\b(?:demandar(?:e|emos|l[oa]s?|les?|te)?|(?:poner|presentar|interponer) (?:una )?(?:demanda|denuncia)|denunciar(?:e|emos|l[oa]s?|les?|te)?|(?:llevar|llevare|llevo|llevaremos|ir|voy) a juicio)\b/u,

  // French ("avocat" alone is also a fruit)
  /\b(?:(?:mon|ma|mes) avocate?s?|(?:contacter|consulter|prendre|saisir) (?:un|une) avocate?|porter plainte|deposer (?:une )?plainte|mise en demeure|poursuites? judiciaires?|(?:aller|irai|irons|vais) en justice|saisir la justice|au tribunal|dgccrf|repression des fraudes)\b/u,

  // Turkish
  /avukat(?!l[ıi]k)|mahkemeye|dava (?:ac|edece)|tuketici hakem|savcil[ıi]g|sikayetvar|suc duyurusu/u,

  // Chinese
  /(?:找|请|請|联系|聯繫|咨询)[个個位]?(?:律师|律師)|我的(?:律师|律師)|起诉|起訴|告你|上法院|法院见|法院見|消费者协会|消費者協會|消协|12315|打官司/u,
];

export const UNCERTAINTY_MARKERS: readonly string[] = [
  "não tenho certeza",
  "não sei",
  "não posso confirmar",
  "não tenho essa informação",
  "preciso verificar",
  "talvez",
  "acho que",
];

export function containsUncertaintyMarkers(text: string): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  for (const m of UNCERTAINTY_MARKERS) {
    if (lower.includes(m)) return true;
  }
  return false;
}
