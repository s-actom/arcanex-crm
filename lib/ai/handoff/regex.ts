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
  /\b(procon|advogad\w*|processar(?!\s+(?:[oa]s?\s+)?(?:(?:meu|minha|seu|sua|este|esta|esse|essa)\s+)?(?:pedido|pagamento|encomenda|compra|reembolso|troca|devolu\w+))|processo\s+judicial|justiça|juiz\w*|reclame\s*aqui|denuncia\w*|denúncia\w*|acionar\s+a\s+justiça|órgão\s+regulador|defensoria|ministério\s+público)\b/i;

/**
 * The two gates above cover Brazilian Portuguese. The lists below add the other
 * languages the product serves (and the European Portuguese gaps). Rule: a request
 * needs a contact verb plus a human target, or a whole-message phrase; a loose common
 * word ("agent", "court", "demanda") never fires. All run on `normalizeForMatch` output.
 */
export function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .replace(/\u2019/gu, "'");
}

/** Start of the message, optionally after a greeting or a menu item number. */
const OPENING = String.raw`^\W*(?:\d{1,2}\W+)?(?:(?:please|hi|hello|hey|hola|bonjour|por\s+favor)\W+)?`;
const phrase = (...parts: string[]) => new RegExp(parts.join(""), "u");

const EN_INTENT = String.raw`(?:\b(?:i\s+(?:want|need|wish|would\s+like|would\s+prefer|'d\s+like)|i'd\s+(?:like|rather|prefer)|can\s+i|could\s+i|may\s+i|let\s+me)\s+(?:to\s+)?|${OPENING})`;
const EN_TARGET = String.raw`(?:(?:a|an|the|some|your|one\s+of\s+your)\s+)?(?:(?:real|live|actual)\s+)?(?:human(?:\s+being)?|person|agent|representative|operator|someone|somebody|manager|supervisor)\b(?!\s+(?:at|in|from)\s+(?:home|work|my)\b)`;
const ES_INTENT = String.raw`(?:(?<!\bno\s)\b(?:quiero|quisiera|necesito|puedo|podria|deseo|prefiero|me\s+gustaria)\s+|${OPENING})`;
const ES_TARGET = String.raw`(?:(?:un|una|el|la|algun|alguna)\s+)?(?:persona|humano|agente|asesora?|ejecutiv[oa]|representante|operadora?|alguien|encargad[oa]|gerente|supervisora?|vendedora?)\b(?!\s+(?:de\s+(?!verdad)|en\s+(?:casa|mi)\b))`;
const FR_INTENT = String.raw`(?:\b(?:je\s+(?:veux|voudrais|souhaite|peux|desire)|j'aimerais|puis-je|besoin\s+de)\s+|${OPENING})`;
const FR_TARGET = String.raw`(?:quelqu'un|(?:un|une|le|la|votre)\s+(?:(?:vrai|vraie)\s+)?(?:humaine?|personne|conseill(?:er|ere)|agent|responsable|operat(?:eur|rice)|vendeur|commerciale?))\b`;

export const HUMAN_REQUEST_PATTERNS: readonly RegExp[] = [
  // Portuguese: what the pt-BR patterns miss
  /(?<!\bnao\s)\b(?:quero|queria|posso|preciso\s+(?:de\s+)?|gostaria\s+de|pretendo|podia)\s*(?:falar|conversar)\s+com\s+(?:(?:um|uma|o|a)\s+)?(?:operadora?|colega|assistente\s+humano|comercial|funcionari[oa]|atendente|humano)\b(?!\s+(?:(?:la\s+)?(?:em|de)\s+(?:casa|minha|meu)|antes)\b)/u,
  // "alguém" only when it closes the request: with a tail it is often someone at home.
  /(?<!\bnao\s)\b(?:quero|queria|posso|preciso\s+(?:de\s+)?|gostaria\s+de|pretendo|podia)\s*(?:falar|conversar)\s+com\s+alguem\b(?=\s*(?:[?.!,]|$|por\s+favor\b|agora\b|d[ae]\s+(?:equipa|equipe|loja|empresa)\b))/u,
  /\b(?:quero|queria|preciso\s+de)\s+(?:um|uma)\s+(?:atendente|humano)\b/u,
  /\b(?:passe|passem|passa|transfira|transfiram|encaminhe|encaminhem|ligue|liguem)-me\s+(?:a|ao|para|com)\s+(?:(?:um|uma|o|a)\s+)?(?:atendente|operadora?|humano|pessoa|colega|assistente\s+humano|alguem|consultor|comercial|responsavel)\b/u,

  // English
  phrase(EN_INTENT, String.raw`(?:talk|speak|chat)\s+(?:to|with)\s+`, EN_TARGET),
  phrase(String.raw`\b(?:transfer|connect|put|pass|redirect|forward|escalate)\s+me\s+(?:over\s+|through\s+)?(?:to|with)\s+`, EN_TARGET),
  /\b(?:i\s+(?:want|need)|give\s+me|get\s+me)\s+(?:a|an)\s+(?:(?:real|live)\s+(?:human|person|agent)|human\s+(?:agent|being)|human(?!\s+[a-z]))\b/u,
  phrase(OPENING, String.raw`(?:(?:(?:a|an)\s+)?(?:real|live)\s+(?:person|human|agent)|human\s+(?:agent|support)|(?:human|agent|representative|operator)\W+please)(?:\W+please)?\W*$`),

  // Spanish
  phrase(ES_INTENT, String.raw`(?:hablar|chatear|conversar)\s+con\s+`, ES_TARGET),
  phrase(String.raw`\b(?:pasa|pase|pasen|comunica|comunique|comuniquen|transfiere|transfiera|deriva|derive)(?:me|nos)\s+(?:con|a)\s+`, ES_TARGET),
  phrase(String.raw`\bme\s+(?:(?:puede[ns]?|podria[ns]?)\s+)?(?:pasas?|pasar|comunicas?|comunicar|transfieres?|transferir|derivas?|derivar)\s+(?:con|a)\s+`, ES_TARGET),
  /\b(?:quiero|necesito)\s+(?:un|una)\s+(?:asesora?|agente\s+humano|humano|persona\s+real)\b(?!\s+(?:de|para|en)\b)/u,

  // French
  phrase(FR_INTENT, String.raw`parler\s+(?:a|avec)\s+`, FR_TARGET),
  /\b(?:passez|transferez)[-\s]moi\s+(?:a\s+)?(?:un|une)\s+(?:(?:vrai|vraie)\s+)?(?:humaine?|personne|conseill(?:er|ere)|agent|responsable)\b/u,
  /\bmettez[-\s]moi\s+en\s+(?:relation|contact)\s+avec\s+(?:un|une)\s+(?:humaine?|personne|conseill(?:er|ere)|agent|responsable)\b/u,
  /\bje\s+(?:veux|voudrais)\s+(?:un|une)\s+(?:conseill(?:er|ere)|vraie?\s+(?:humaine?|personne))\b/u,

  // Turkish (the dotless i survives the normalisation)
  /(?:insan(?:la)?|temsilci(?:si|niz)?(?:yle|le)?|yetkili(?:\s+biri(?:si)?)?(?:yle)?|gercek\s+(?:bir\s+)?(?:insan|kisi)(?:yle)?|birisiyle|canl[ıi]\s+destek)\s+(?:ile\s+)?(?:gorus|konus)(?:m[ae]k\s+ist(?:iyorum|erim|iyoruz)|[ae]bilir\s+miyim)/u,
  /(?:temsilci(?:ye|nize|sine)|insana|yetkiliye)\s+(?:bagla|aktar)(?:y[ıi]n|r\s+m[ıi])/u,

  // Chinese
  /(?<![不需无無])(?:想要|想|要|需要|可以|能不能|能否|请|請|帮我|幫我)(?:找|跟|和|与|與|联系|聯繫)?(?:一?[个個位])?(?:真人|人工(?!智能|费|費))/u,
  /(?<!不要|不用|无需)(?:转|轉)(?:接)?(?:到)?(?:真人|人工(?!智能))/u,
  /^[\s\p{P}]*(?:人工客服|真人客服)[\s\p{P}]*$/u,
];

export const LEGAL_PATTERNS: readonly RegExp[] = [
  // Portuguese (Portugal)
  /\b(?:livro\s+de\s+reclamacoes|tribunal|tribunais|julgados?\s+de\s+paz|acao\s+judicial|via\s+judicial)\b/u,
  /\b(?:apresentar|fazer|formalizar|registar|registrar|avancar\s+com)\s+(?:uma\s+)?(?:queixa|participacao)\b/u,
  /\b(?:a|na|da|para\s+a)\s+(?:deco|asae|anacom|cnpd)\b/u,

  // English
  /\b(?:lawyers?|attorneys?|solicitors?|lawsuit|litigation|ombudsman|trading\s+standards|better\s+business\s+bureau|consumer\s+protection)\b/u,
  /\b(?:legal\s+action|small\s+claims|(?:to|in)\s+court|formal\s+complaint|(?:will|going\s+to|gonna|'ll)\s+sue|sue\s+(?:you|your)|suing)\b/u,

  // Spanish
  /\b(?:abogad[oa]s?|juzgados?|juez|profeco|indecopi|sernac|defensa\s+del\s+consumidor|(?:libro|hoja)s?\s+de\s+reclamaciones|acciones\s+legales|demanda\s+judicial)\b/u,
  /\b(?:demandar(?:l[oa]s?|les?|te)?|(?:poner|presentar|interponer)\s+(?:una\s+)?(?:demanda|denuncia)|denunciar(?:l[oa]s?|les?|te)?|a\s+juicio)\b/u,

  // French ("avocat" alone is also a fruit)
  /\b(?:(?:mon|ma|mes)\s+avocate?s?|(?:contacter|consulter|prendre|saisir)\s+(?:un|une)\s+avocate?|porter\s+plainte|deposer\s+(?:une\s+)?plainte|mise\s+en\s+demeure|poursuites?\s+judiciaires?|en\s+justice|dgccrf|repression\s+des\s+fraudes)\b/u,

  // Turkish
  /(?:avukat|mahkeme|dava\s+ac|tuketici\s+hakem|savcil[ıi]g|sikayetvar|suc\s+duyurusu)/u,

  // Chinese
  /(?:律师|律師|起诉|起訴|法院|消费者协会|消費者協會|消协|12315|诉讼|訴訟)/u,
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
