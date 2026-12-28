/**
 * O IDIOMA DO TURNO — a única porta por onde a prosa do motor muda de língua.
 *
 * ─── O defeito que este módulo existe para fechar (#4260, item 1) ───────────
 *
 * O motor do agente injeta, a cada turno, prosa FIXA em português: a persona
 * neutra, o bloco da consulta interna do caso, as regras residentes de
 * transparência/autoria/casos, o bloco da prévia, a instrução de fechamento, o
 * system do Operador e a descrição de `update_lead_state`. Nada disso passava
 * pelo dicionário de i18n, e o idioma da organização nem chegava ao motor. Com
 * o cliente escrevendo em espanhol, o modelo lia um prompt inteiro em português
 * e derivava para o português no meio da conversa — sem ninguém trocar de
 * idioma.
 *
 * ─── A regra, e por que ela mora num módulo só ─────────────────────────────
 *
 * Quem decide a língua é `organizations.locale` (`idiomaDoMotor`), e quem
 * TRADUZ é `traduzir` — o dicionário de `lib/i18n`, onde a chave é o próprio
 * texto em português e `pt-BR` devolve a chave intacta. Nenhum bloco pergunta
 * `locale === "es"`: os pontos de injeção chamam `falaDoMotor(textoPt, idioma)`
 * e o dicionário responde. Um `if` por idioma espalhado pelo motor é o
 * anti-padrão que este arquivo existe para impedir — cada frase nova voltaria a
 * nascer só em português no dia em que alguém esquecesse o ramo.
 *
 * ─── De onde vem o idioma, e por que não custa consulta nova ───────────────
 *
 * O turno já lê a linha da organização para o fuso (`fuso-da-org.ts`), uma vez
 * por turno. A leitura passou a trazer `locale` na MESMA query
 * (`fatosDaOrganizacao`), então o idioma chega à montagem sem uma segunda ida
 * ao banco. Falha de leitura degrada para `pt-BR`, nunca derruba o atendimento:
 * idioma é acessório perto de uma resposta que não sai.
 *
 * ─── O que este módulo NÃO traduz, e por quê (exceção declarada) ───────────
 *
 *  1. `inputSchema` / `.describe()` / nomes de campo das ferramentas. É
 *     contrato executado: o handler lê `body`, `stage`, `motivo_codigo`, e os
 *     valores (`requested_human`, `critical_stage`) são enumerados pelo código.
 *     Traduzir a chave muda comportamento, não idioma. As descrições das
 *     ferramentas seguem o mesmo vocabulário das mensagens de ENSINO que o
 *     handler devolve ao modelo em português ("encerre o turno agora"), e
 *     `scripts/ops-count-prefix.ts` mede esse prefixo — por isso a descrição de
 *     `update_lead_state` (a que carrega a regra do item 1) é traduzida e as
 *     demais ficam registradas aqui como pendência declarada, não como
 *     esquecimento.
 *  2. `agendaSystemBlock(toolIds, idioma)`: o texto é COMPOSTO por
 *     `tem(ferramenta)` — cada ramo nomeia um conjunto diferente de
 *     ferramentas. Por isso ele não entra no dicionário como bloco inteiro:
 *     cada pedaço FIXO passa por `falaDoMotor` no próprio construtor, e os
 *     nomes de ferramenta (código) viajam iguais em qualquer idioma. Em
 *     `pt-BR` cada pedaço volta byte a byte; a tradução acontece só onde há
 *     prosa. Era a exceção declarada até a onda 3828.
 *  3. O JSON do fechamento (`commitments`, `objections`, `next_action`,
 *     `rolling_summary`, `declaracao`…) tem chaves que o parser lê: a prosa em
 *     volta muda de língua, as chaves não.
 */
import { FERRAMENTA_EXTERNA } from '@/lib/mcp/servidor-externo/leitura-remota';
import { asSchema, jsonSchema } from 'ai';

import { entradaDoCatalogo } from '@/lib/i18n/catalogos';
import { traduzir } from '@/lib/i18n/dicionario';
import { normalizarIdioma, type Idioma } from '@/lib/i18n/idiomas';

export type { Idioma };

/**
 * As frases em português medidas no item 1 da #4260 — o inventário que o teste
 * usa como régua. Elas são o que o modelo lia TODO turno, em qualquer idioma.
 */
export const FRASES_PT_DO_ITEM_1: readonly string[] = [
  'Você é o assistente interno desta equipe de atendimento.',
  'Nunca invente: sem trecho que sustente, não declare.',
  'Nunca invente avanço sem evidência na conversa.',
  'Nunca invente um `slug`',
  'Você é o operador do sistema.',
];

/** O idioma gravado na organização, degradando para o padrão do produto. */
export function idiomaDoMotor(bruto: string | null | undefined): Idioma {
  return normalizarIdioma(bruto);
}

/**
 * A prosa do motor no idioma pedido — a ÚNICA função de resolução.
 *
 * `pt-BR` devolve o texto de hoje, byte a byte (é o contrato de `traduzir`: a
 * chave é o português). Idioma sem tradução também degrada para o português em
 * vez de mostrar chave crua: uma tradução parcial não pode deixar o prompt pior
 * do que estava.
 *
 * ⚠️ Corpo em expressão, e não em bloco: é a forma que
 * `tests/unit/i18n-espanhol-cobre-a-tela` reconhece como PASSA-ADIRETO. Aqui o
 * parâmetro é a própria chave de quem chama (os blocos são constantes em
 * português), e não dado de operador escolhido na tela.
 */
export const falaDoMotor = (texto: string, idioma: Idioma): string => traduzir(texto, idioma);

/**
 * A conjunção entre NOMES DE FERRAMENTA no texto do prompt (`"`a` ou `b`"`).
 *
 * Não mora no dicionário de UI: são dois caracteres que juntam CÓDIGO (nomes de
 * tool), e uma chave genérica `" ou "` colidiria com qualquer `" ou "` de tela.
 * Aqui é o módulo do idioma — o único ponto que pode decidir comparando o
 * locale, por desenho (ver o cabeçalho). `pt-BR` devolve o `" ou "` de hoje
 * byte a byte; o espanhol recebe o `" o "` que fecha a frase.
 */
export function conjuncaoDeFerramentas(idioma: Idioma): string {
  if (idioma === 'nl') return ' of ';
  return idioma === 'es' ? ' o ' : ' ou ';
}

/**
 * As ferramentas com a descrição no idioma do turno.
 *
 * Nome, schema e `execute` passam intactos: só a prosa muda. Ferramenta sem
 * tradução no dicionário volta igual — e é assim que a exceção declarada no
 * cabeçalho se comporta na prática, sem lista paralela para envelhecer.
 *
 * ⚠️ `description` do AI SDK pode ser FUNÇÃO (descrição dinâmica, resolvida a
 * cada chamada). Ela não é prosa do motor: não tem texto para traduzir e
 * continua intacta. Só a descrição em string passa pelo dicionário.
 */
export function ferramentasNoIdioma<T extends object>(
  tools: Record<string, T>,
  idioma: Idioma,
): Record<string, T> {
  const saida: Record<string, T> = {};
  for (const [nome, tool] of Object.entries(tools)) {
    // An external server's text is not product prose: it reaches the model as written.
    if (FERRAMENTA_EXTERNA in tool) {
      saida[nome] = tool;
      continue;
    }
    const descricao = (tool as { description?: unknown }).description;
    const traduzida =
      typeof descricao === 'string'
        ? ({ ...tool, description: falaDoMotor(descricao, idioma) } as T)
        : tool;
    saida[nome] = idioma === 'pt-PT' || idioma === 'nl'
      ? comParametrosNoIdioma(traduzida, idioma, nome === 'send_message')
      : traduzida;
  }
  return saida;
}

/** A description may be a product sentence with more paragraphs appended at run time. */
function comParagrafosNoIdioma<T extends object>(tool: T, idioma: Idioma, porLinha: boolean): T {
  const { description } = tool as { description?: unknown };
  if (typeof description !== 'string') return tool;
  const traduzida = description
    .split('\n\n')
    .map(
      (paragrafo) =>
        entradaDoCatalogo(idioma, paragrafo) ??
        // The send tool glues a product header to the company's materials: match line by line.
        (porLinha
          ? paragrafo
              .split('\n')
              .map((linha) => entradaDoCatalogo(idioma, linha) ?? linha)
              .join('\n')
          : paragrafo),
    )
    .join('\n\n');
  return traduzida === description ? tool : { ...tool, description: traduzida };
}

/** Parameter descriptions reach the model too. Field names, enums and validation stay. */
function comParametrosNoIdioma<T extends object>(original: T, idioma: Idioma, porLinha: boolean): T {
  const tool = comParagrafosNoIdioma(original, idioma, porLinha);
  const { inputSchema } = tool as { inputSchema?: unknown };
  if (inputSchema === undefined) return tool;
  const esquema = asSchema(inputSchema as Parameters<typeof asSchema>[0]);
  const traduzirDescricoes = (no: unknown): unknown => {
    if (Array.isArray(no)) return no.map(traduzirDescricoes);
    if (no === null || typeof no !== 'object') return no;
    return Object.fromEntries(
      Object.entries(no).map(([chave, valor]) => [
        chave,
        chave === 'description' && typeof valor === 'string'
          ? (entradaDoCatalogo(idioma, valor) ?? valor)
          : traduzirDescricoes(valor),
      ]),
    );
  };
  return {
    ...tool,
    inputSchema: jsonSchema(
      () => Promise.resolve(esquema.jsonSchema).then(traduzirDescricoes) as never,
      { validate: esquema.validate },
    ),
  };
}

/** The seeded platform playbook names pt-BR for every organization. */
const LINGUA_DA_PLATAFORMA = /sempre em(\s+)português do Brasil/;
const LINGUA_POR_IDIOMA: Record<Exclude<Idioma, 'pt-BR'>, string> = {
  'pt-PT': 'português europeu',
  en: 'inglês',
  es: 'espanhol',
  fr: 'francês',
  nl: 'neerlandês',
};

/**
 * What the seeded layer said about a request for a person. The system hands over only the
 * requests its rules recognise, so a model that only confirmed promised a transfer nobody made.
 * The seed never replaces the version an installation already has: this one sentence is
 * corrected on reading, and a layer whose owner rewrote it stays as written.
 */
const PEDIDO_DE_PESSOA_ANTIGO =
  /acolha o pedido de imediato — a\s+transferência é feita pelo sistema, você apenas confirma que vai acontecer\./;
const PEDIDO_DE_PESSOA = `não anuncie a passagem: chame
  \`request_human_handoff\` neste mesmo turno, como a descrição dela indica: só essa
  ferramenta passa a conversa e avisa a equipe e a pessoa. Nunca diga que vai transferir, ou
  que já transferiu, sem chamá-la. Se você não a tiver, não prometa a transferência.`;

/**
 * The platform layer as this organization should read it. Applied when the prompt is
 * assembled, so it reaches the version already stored in the database without rewriting
 * it, and leaves alone a layer whose owner removed that sentence.
 */
export function plataformaNoIdioma(gravado: string, idioma: Idioma): string {
  const conteudo = gravado.replace(PEDIDO_DE_PESSOA_ANTIGO, () => PEDIDO_DE_PESSOA);
  if (idioma === 'pt-BR') return conteudo;
  // The shipped text has a fixed translation in the catalog; an edited one only gets the
  // language sentence adjusted.
  const traduzido = entradaDoCatalogo(idioma, conteudo);
  if (traduzido !== undefined) return traduzido;
  return conteudo.replace(
    LINGUA_DA_PLATAFORMA,
    (_frase, espaco: string) =>
      `por omissão em${espaco}${LINGUA_POR_IDIOMA[idioma]} (se a pessoa escrever noutra língua, siga a dela)`,
  );
}

/**
 * A passada de idioma dos blocos residentes do `system` — UMA, depois da
 * montagem.
 *
 * A ordem dos blocos mora em `blocosDoSistemaDoTurno` (`inbound-turn.ts`),
 * onde dá para ler, e a diretiva de idioma é o último deles; traduzir bloco a bloco no momento do
 * `push` espalharia a decisão de idioma por seis linhas e obrigaria cada
 * construtor a receber `idioma`. Aqui o bloco em português é a chave: bloco sem
 * tradução volta igual, e `pt-BR` devolve a lista como está.
 */
export function blocosNoIdioma(blocos: readonly string[], idioma: Idioma): string[] {
  return blocos.map((bloco) => falaDoMotor(bloco, idioma));
}

/** O bloco do prompt que nomeia a língua do atendimento — em português, a chave. */
export const DIRETIVA_DE_IDIOMA_PT =
  '## Idioma da conversa\n' +
  'Esta organização atende em português (Brasil). Responda ao lead nesse idioma e no idioma em que ele ' +
  'escrever — siga a pessoa, não imponha o seu. O texto das suas instruções internas não é a língua do ' +
  'atendimento: se o lead escreve em espanhol ou em inglês, a resposta sai em espanhol ou em inglês, ' +
  'mesmo que as regras acima estejam em português.';

/**
 * A diretiva de idioma do turno.
 *
 * É a parte que conserta o comportamento mesmo quando algum bloco vizinho ainda
 * está em português (ver as exceções no cabeçalho): sem ela, o modelo infere a
 * língua da resposta do prompt, não da conversa.
 */
export function diretivaDeIdioma(idioma: Idioma): string {
  return falaDoMotor(DIRETIVA_DE_IDIOMA_PT, idioma);
}
