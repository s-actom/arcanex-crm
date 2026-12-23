/**
 * Sentences that name a person, or say to call one, and in which nobody is asking for it.
 *
 * They are read on the normalised words and not on the word classes: what tells them apart is a
 * condition ("se precisar"), a job ("sou atendente") or thanks, and no request is made of those.
 * In doubt the message stays a request, as it was.
 */

const one = (...patterns: string[]) => `(?:${patterns.join("|")})`;

/** "se precisar", "em caso de urgência", "if urgent", "in an emergency", "any questions". */
const CONDITION = one(
  "se (?!liga\\b)[a-z]",
  "(?:caso|if|should|sempre que|siempre que|lorsque) [a-z]",
  "si (?!por favor|claro|senor)[a-z]",
  "quando (?:[a-z]+ ){0,3}[a-z]*(?:[aeio]r|rem)\\b",
  "cuando (?:necesite|quiera|tenga|haya)",
  "(?:when|whenever|quand) (?:you|vous) (?:need|want|arrive|have|get|are|arrivez|avez|aurez|voulez|serez)\\b",
  "(?:em|no|in|en|en el) cas[eo]?s? [a-z]",
  "(?:em|in an|en|en una) (?:emergenc|urgenc)",
  "(?:qualquer|cualquier|any) [a-z]",
  "(?:na duvida|fora do horario|fuera de horario|after hours)\\b",
);
/** "para cancelar", "for refunds"; but not "para com isso", "to be honest", "pra resolver logo". */
const PURPOSE = one(
  "(?:para|pra) (?!(?:com|de|tudo|ai|ja|por|logo|ser|falar a verdade|resolver|solucionar|arreglar|acabar|agilizar)\\b)[a-z]",
  // A list, because "tô esperando" loses its accent and starts the same way.
  "to (?:book|buy|cancel|change|check|claim|collect|confirm|enter|exchange|get|make|open|order|pay|place|reach|report|request|return|schedule|speak|talk|track|update)\\b",
  "for (?!god|goodness|heaven|christ|the (?:love|last)|real|once)[a-z]",
  "pour (?!(?:la derniere|etre|l'amour|regler|resoudre|en finir)\\b)[a-z]",
);
const LINK = "^\\W*(?:(?:e|mas|ou|and|but|or|y|o|pero|et|mais) )?";
const STARTS_WITH_CONDITION = new RegExp(LINK + CONDITION, "u");
const STARTS_WITH_CONDITION_OR_PURPOSE = new RegExp(LINK + one(CONDITION, PURPOSE), "u");
/** "Precisa de ajuda? Chame o gerente!" */
const ASKS_READER_IF_IN_NEED =
  /^\W*(?:voce |vc |do you |have )?(?:(?:algum|alguma|any|tem|tiene|got) )*(?:(?:precis|necesit)[a-z]+ (?:de )?(?:ajuda|ayuda|algo|alguma coisa|falar|hablar|suporte)|need|besoin|duvida|dudas?\b|question|problem|trouble|urgente?\W*$|urgencia|emergenc)/u;
/** The condition is the customer's own trouble ("if you can't help me", "se é assim") or good manners ("se puder"). */
const OWN_TROUBLE = new RegExp(
  one(
    "\\b(?:nao|n|nunca|nem|ninguem|not|never|nobody|cannot|unable|nadie|ne|pas|personne|eu|me|mim|comigo|i|my|yo|mi|je|moi)\\b",
    "\\b(?:no one|[a-z]+n't|(?:j|m|n)')",
    // "se meu pedido sumiu". "Mon to Fri" and "fin de mes" are dates, not possessives.
    "\\b(?:meus?|minhas?|mis|m(?:a|on) (?!to\\b|through\\b|and\\b)[a-z]|mes [a-z]+[sx]\\b)",
    "\\bsi\\b.*\\bno\\b",
    "^\\W*(?:se|si) [^,]*\\b(?:assim|isso|isto|nisso|desse jeito|asi|eso|comme ca)\\b",
    "\\bif (?:this|that)(?:'s| is) (?:how|the way|the case|what|all)\\b",
    "\\bquando (?:e que|vao|vai|voces?|vcs?)\\b",
    "^\\W*(?:se|si|if|quando) (?:(?:faz|fizer) favor|(?:for |es |it's |c'est )?(?:possivel|possible|posible)|(?:der|puder(?:em|es)?|puede[ns]?|(?:you|vous|tu) (?:can|could|please|pouvez|peux)))\\W*$",
  ),
  "u",
);

const LOOK_AROUND = 200;

/**
 * Is the order between `start` and `end` ("chame o responsável") advice to whoever reads it?
 *
 * Automatic replies say "em caso de urgência, chame o responsável". A customer who wants the
 * manager says so without a condition, or with one that tells what went wrong.
 */
export function isAdvice(normalized: string, start: number, end: number): boolean {
  const before = normalized.slice(Math.max(0, start - LOOK_AROUND), start);
  const sentence = before.trimEnd().split(/[.!;\n\u2026]|(?<=\?)(?!\?)/u).at(-1)!;
  if (sentence.endsWith("?")) return ASKS_READER_IF_IN_NEED.test(sentence.replace(/\?+$/u, "")) && !OWN_TROUBLE.test(sentence);
  const clauses = sentence.split(/[,:()]/u);
  const [, next = ""] = normalized.slice(end, end + LOOK_AROUND).split(/[.!?;\n\u2026]/u)[0]!.split(",");
  return (
    clauses.some((clause) => STARTS_WITH_CONDITION_OR_PURPOSE.test(clause) && !OWN_TROUBLE.test(clause)) ||
    (STARTS_WITH_CONDITION.test(next) && !OWN_TROUBLE.test(next))
  );
}

/** "sou atendente de farmácia", "vaga de atendente", "I'm an agent at a travel company". */
const JOB = new RegExp(
  `\\b${one(
    "(?:sou|fui|eu era|trabalho (?:como|de)|trabalhei (?:como|de)|vagas? (?:de|para|pra)|(?:emprego|cargo|curso|curriculo) (?:de|como|para|pra))",
    "(?:i am|i'm|i was|(?:work|worked|working) as|(?:job|vacancy|position) (?:as|for))",
    "(?:soy|trabajo (?:de|como)|(?:puesto|vacante|empleo) (?:de|para))",
    "(?:je suis|je travaille comme|(?:poste|emploi) de)",
  )} (?:(?:um|uma|an?|the|un|una|une|tambem|also|ja) ){0,2}$`,
  "u",
);

/** What somebody did: "o atendente [Carla] me explicou", "the agent explained", "le conseiller m'a tout expliqué". */
const DID_IT = new RegExp(
  `^(?: (?!(?:por|pf|please|que|who|that|qui|nao|n|nunca|nem|mal|so|quase|tampoco|casi|not|never|barely|hardly|almost|ne)\\b)[a-z]+)?(?: (?:ja|me|nos|tambem|ontem|hoje|ya|has|have|already|just|m'a|a|nous|deja|tout|bien)){0,4} ${one(
    "(?:explic|ajud|resolv|orient|esclarec|tir|confirm|inform|respond|lig|envi)(?:ou|eu|iu)",
    "(?:me |nos )?atendeu (?:muito |super |tao )?bem",
    "(?:foi|fue|was|etait|a ete) ",
    "(?:explained|helped|solved|answered|confirmed|sorted)",
    "(?:explico|ayudo|resolvio|aclaro|respondio|confirmo)",
    "(?:explique|aidee?|repondu|confirme|resolu)",
  )}(?:(?: me| it)?(?: (?:com|sobre|with|about|con|avec|sur))? (?:[oa]s?|minhas?|meus?|the|my|el|la|mis?|le|ma|mon) (?!(?:errad[oa]|metade|contrario|resto|mitad|wrong|half)\\b)[a-z]+| (?:me|it))?\\b`,
  "u",
);
const THE = /(?:^|[^a-z])(?:[oa]s?|the|el|la|le|l'|se[ur]|sua|su|your|votre) $/u;
/** "gostei muito da [atendente]", "parabéns ao [atendente]" */
const PRAISES = /\b(?:gostei|adorei|amei|parabens|elogi[a-z]+)(?: [a-z]+){0,3} (?:d[oa]s?|ao?s?|pel[oa]s?) $/u;
const PLEASED = new RegExp(
  `\\b${one(
    "atendeu (?:muito |super |tao )?bem|obrigad[oa]|valeu|agradec|gostei|adorei|amei|parabens|otim[oa]|excelente|perfeit|maravilh|simpatic|atencios|educad[oa]|gentil|prestativ",
    "thank|incrivel|great|lovely|kind|helpful|gracias|amable|merci|sympa",
  )}`,
  "u",
);
/**
 * All that may stand beside the thanks: greetings, praise and how well it went. It is a list of what
 * asks for nothing, so any other word ("deixa eu falar com ele", "caiu a ligação") keeps the request.
 */
const COURTESY = new RegExp(
  `\\b${one(
    "oi|ola|bo[am]|dia|tarde|noite|ok|tchau|abracos?|hi|hello|good|morning|afternoon|evening|bye|hola|buen[oa]s|dias|tardes|noches|bonjour|bonsoir",
    "obrigad[oa]|valeu|agradeco|thanks?(?: you)?(?: (?:so|very) much)?|(?:much|mil )?gracias|merci(?: beaucoup)?|muchas",
    "(?:pel[oa]|por (?:la|su)|for (?:the|your)|pour (?:l'|votre )) ?(?:ajuda|atencao|atendimento|ayuda|atencion|help|aide)",
    "gostei|adorei|amei|parabens|otim[oa]|excelente?|perfeit[oa]|maravilhos[oa]|simpatic[oa]|atencios[oa]|educad[oa]|gentil(?:le)?|prestativ[oa]|amor|nota (?:10|dez|mil)",
    "incrivel|great|lovely|kind|helpful|amable|sympa",
    "muito|super|bem|bastante|tudo|certinho|direitinho|rapidinho|very|everything|all|well|muy|mucho|bien|todo|tres|tout",
    "ontem|hoje|yesterday|today|ayer|hoy|hier",
    "[oa]s?|uma?|d[eoa]s?|aos?|pel[oa]|e|foi|the|an|and|was|el|la|un[ae]?|y|fue|le|et",
  )}\\b`,
  "gu",
);

/**
 * Tells whether the person named between `start` and `end` is somebody the customer talks about,
 * and does not ask for. Praise does it only when the rest of the message asks for nothing.
 */
export function talkedAbout(normalized: string, start: number, end: number): boolean {
  const before = normalized.slice(Math.max(0, start - LOOK_AROUND), start);
  if (JOB.test(before)) return true;
  const didIt = THE.test(before) ? DID_IT.exec(normalized.slice(end, end + LOOK_AROUND)) : null;
  if ((!didIt && !PRAISES.test(before)) || !PLEASED.test(normalized)) return false;
  const rest = `${normalized.slice(0, start)} ${normalized.slice(end + (didIt?.[0].length ?? 0))}`;
  return !/[\p{L}\p{N}?]/u.test(rest.replace(COURTESY, ""));
}
