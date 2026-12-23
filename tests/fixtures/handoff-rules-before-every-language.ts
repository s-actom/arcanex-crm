/**
 * The rules that recognised a request for a person and a legal subject before every language of
 * the product was served (commit 07209adc89), copied word for word.
 *
 * Frozen on purpose: `handoff-keeps-what-customers-had.test.ts` compares today's rules with
 * these. Do not update them when the rules change.
 */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/gu, '');
}

const HUMAN_HANDOFF_PATTERNS: readonly RegExp[] = [
  /\b(?:falar|conversar)\s+com\s+(?:um[a]?\s+)?(?:atendente|humano|pessoa|gente|consultor|vendedor|representante|responsavel)\b/,
  /\bme\s+(?:passa|passe|transfere|transfira|encaminha|encaminhe|manda|mande)\s+(?:pra|para|pro)\s+(?:um[a]?\s+)?(?:atendente|humano|pessoa|gente|setor|comercial)\b/,
  // "atendimento humano" só é PEDIDO com intenção junto (issue 5631): a expressão
  // solta casava a fala DESCRITIVA do lead ("estamos com o atendimento humano nos
  // horários tranquilos") e passava a conversa antes do modelo. Sem intenção, o
  // turno segue para o modelo, que tem a tool `request_human_handoff` e decide.
  //   - verbo de vontade/necessidade: "quero / preciso do / prefiro … atendimento humano";
  /(?<!\bnao\s)\b(?:quero|queria|gostaria\s+de|prefiro|preferia|preciso\s+d[eo]|precisava\s+d[eo]|solicito|peco)\s+(?:um\s+|o\s+)?atendimento\s+humano\b/,
  //   - encaminhamento: "me passa pro / me transfere para o atendimento humano";
  /\bme\s+(?:passa|passe|passar|transfere|transfira|transferir|encaminha|encaminhe|encaminhar|manda|mande|mandar|coloca|coloque|colocar)\s+(?:pra|para|pro|ao|no)\s+(?:o\s+)?atendimento\s+humano\b/,
  //   - contato: "falar com o atendimento humano";
  /\b(?:falar|conversar)\s+com\s+(?:o\s+|um\s+)?atendimento\s+humano\b/,
  //   - chamado no INÍCIO da frase: "chama o atendimento humano", "cadê o atendimento humano?".
  //     A âncora impede "a gente chama o atendimento humano de suporte" (descrição);
  /(?:^|[.!?,]\s*)\W*(?:(?:pode|poderia|consegue)\s+)?(?:me\s+)?(?:chama|chame|chamar|aciona|acione|acionar|cade)\s+(?:o\s+|um\s+)?atendimento\s+humano\b/,
  //   - a mensagem INTEIRA é o pedido: "Atendimento humano", "por favor atendimento humano", "atendimento humano urgente";
  /^\W*(?:(?:oi|ola|bom\s+dia|boa\s+tarde|boa\s+noite|por\s+favor)\W+)?atendimento\s+humano(?:\W+(?:por\s+favor|pf|pfv|pfvr|agora|urgente|ja))*\W*$/,
  //   - a mensagem ABRE com a pergunta: "tem atendimento humano?", "vcs tem atendimento humano? preciso…".
  //     Pergunta respondida na sequência ("Tem atendimento humano? Temos sim…") é descrição.
  /^\W*(?:(?:voces|vcs|vc)\s+)?(?:tem|teria|existe|ha)\s+(?:algum\s+|um\s+|o\s+)?atendimento\s+humano(?:\s+(?:ai|aqui))?\s*\?(?![?!\s]*(?:temos|sim|nao|claro|tem\s+(?:sim|nao))\b)/,
  /\b(?:atendente|humano|pessoa)\s+de\s+verdade\b/,
];

const SEPARADOR_DE_ITEM = /\n|\s[/|•]\s/;

const OPCAO_NUMERADA = /(?:^|\n|\s[/|•]\s)\s*\*{0,2}\d{1,2}\s*[-–—.)\]]|\*\d{1,2}\*|\d\ufe0f?\u20e3/g;

const ITEM_NUMERADO = /^\s*\*{0,2}\d{1,2}\s*[-–—.)\]]|\*\d{1,2}\*|\d\ufe0f?\u20e3/;

const INSTRUCOES_DE_MENU: readonly RegExp[] = [
  /\bdigite\s+(?:o\s+|a\s+)?(?:numero|opcao|palavra)\b/,
  /\b(?:responda|responde|escolha|escolhe|selecione|seleciona|aperte|toque)\s+(?:com\s+)?(?:o\s+|a\s+|um\s+|uma\s+)?(?:numero|opcao|palavra)\b/,
  /\bopcao\s+desejada\b/,
  /\bmenu\s+(?:de\s+opcoes|abaixo|acima|principal)\b/,
  /\b(?:as|nas)\s+opcoes\s+(?:abaixo|acima|ao\s+lado)\b/,
];

const MARCAS_DE_ROBO: readonly RegExp[] = [
  /(?<!\bnao\s+)\bsou\s+(?:o|a|um|uma)\s+(?:assistente\s+(?:virtual|digital)|robo|bot)\b/,
  /\best[ae]\s+(?:e\s+uma\s+(?:mensagem|resposta)\s+automatica|(?:mensagem|resposta)\s+e\s+automatica)\b/,
];

function ehMenuDeOpcoesNumeradas(mensagem: string): boolean {
  if (mensagem.trim() === '') return false;
  const normalizada = normalize(mensagem);
  if (INSTRUCOES_DE_MENU.some((re) => re.test(normalizada))) return true;
  const opcoes = normalizada.match(OPCAO_NUMERADA);
  return opcoes !== null && new Set(opcoes.map((o) => o.replace(/\D/gu, ''))).size >= 2;
}

function pedidoEhOpcaoDoMenu(mensagem: string): boolean {
  if (!ehMenuDeOpcoesNumeradas(mensagem)) return false;
  const normalizada = normalize(mensagem);
  const numerados = normalizada.split(SEPARADOR_DE_ITEM).filter((item) => ITEM_NUMERADO.test(item));
  if (numerados.some((item) => HUMAN_HANDOFF_PATTERNS.some((re) => re.test(item)))) return true;
  return numerados.length > 0 && INSTRUCOES_DE_MENU.some((re) => re.test(normalizada));
}

function ehMensagemDeRobo(mensagem: string): boolean {
  if (mensagem.trim() === '') return false;
  const normalizada = normalize(mensagem);
  return MARCAS_DE_ROBO.some((re) => re.test(normalizada));
}

export const G1_REGEX =
  /\b(quero|preciso|posso)\s+(falar|conversar|atendimento|atendente|humano|pessoa|gente|alguem|alguém|operador|gerente)\b|\b(humano|atendente|operador)\s+por\s+favor\b|\bsai\s+do\s+bot\b|\bnão\s+(quero|gosto)\s+(de\s+)?(robô|bot|automatic\w*)\b/i;

export const G4_LEGAL_REGEX =
  /\b(procon|advogad\w*|processar|processo\s+judicial|justiça|juiz\w*|reclame\s*aqui|denuncia\w*|denúncia\w*|acionar\s+a\s+justiça|órgão\s+regulador|defensoria|ministério\s+público)\b/i;

/** What the published agent did: the request passes unless the message is a robot's. */
export function engineHandedOver(message: string): boolean {
  const normalized = normalize(message);
  return (
    message.trim() !== "" &&
    HUMAN_HANDOFF_PATTERNS.some((re) => re.test(normalized)) &&
    !pedidoEhOpcaoDoMenu(message) &&
    !ehMensagemDeRobo(message)
  );
}
