/**
 * The pt-PT catalog only carries the phrases someone rewrote by hand. Everything else
 * falls back to the pt-BR source, so the fallback itself is converted to European
 * vocabulary here. A catalog entry always wins: write one when a phrase needs more
 * than a word swap (verb regency, a distant adjective).
 */

/** Not inside an identifier, a path, a file name or a `{placeholder}`. */
const START = String.raw`(?<![\p{L}_/.\x60{])`;
const END = String.raw`(?![\p{L}_}])`;
const word = (pattern: string) => new RegExp(`${START}(?:${pattern})${END}`, "giu");

/** Keeps the capital letter of what is being replaced. */
function sameCase(from: string, to: string): string {
  const first = from.charAt(0);
  return first === first.toLowerCase() ? to : to.charAt(0).toUpperCase() + to.slice(1);
}

/** tela → ecrã turns the words around it masculine. */
const TO_MASCULINE: Record<string, string> = {
  a: "o", as: "os", uma: "um", na: "no", nas: "nos", da: "do", das: "dos", pela: "pelo",
  pelas: "pelos", à: "ao", às: "aos", esta: "este", essa: "esse", estas: "estes",
  essas: "esses", desta: "deste", dessa: "desse", nesta: "neste", nessa: "nesse",
  numa: "num", nenhuma: "nenhum", outra: "outro", outras: "outros", própria: "próprio",
  mesma: "mesmo", toda: "todo", todas: "todos", nova: "novo", novas: "novos",
  próxima: "próximo", primeira: "primeiro", segunda: "segundo", última: "último",
  única: "único", minha: "meu", sua: "seu", nossa: "nosso", bloqueada: "bloqueado",
  inteira: "inteiro", cheia: "inteiro", aberta: "aberto", pequena: "pequeno",
  pequenas: "pequenos",
};

/** aplicativo → aplicação turns them feminine. */
const TO_FEMININE: Record<string, string> = {
  o: "a", os: "as", um: "uma", no: "na", nos: "nas", do: "da", dos: "das", pelo: "pela",
  ao: "à", aos: "às", este: "esta", esse: "essa", deste: "desta", desse: "dessa",
  neste: "nesta", nesse: "nessa", num: "numa", nenhum: "nenhuma", outro: "outra",
  outros: "outras", próprio: "própria", mesmo: "mesma", todo: "toda", todos: "todas",
  novo: "nova", novos: "novas", primeiro: "primeira", meu: "minha", seu: "sua",
  seus: "suas", nosso: "nossa", conectado: "ligada", conectados: "ligadas",
  registrado: "registada", registrados: "registadas", instalado: "instalada",
  autorizado: "autorizada",
};

/** A noun that changes gender, with up to two words before it and one after it. */
function regender(text: string, noun: string, forms: [string, string], map: Record<string, string>) {
  const agreeing = Object.keys(map).join("|");
  const re = new RegExp(
    `${START}((?:(?:${agreeing})\\s+){0,2})(${noun})(s?)((?:\\s+(?:${agreeing}))?)${END}`,
    "giu",
  );
  const swap = (part: string) =>
    part.replace(/\p{L}+/gu, (w) => sameCase(w, map[w.toLowerCase()] ?? w));
  return text.replace(re, (_all, before: string, found: string, plural: string, after: string) => {
    // "ecrã a ...": an article or preposition after the noun belongs to what follows.
    const adjective = after.trim().length > 3 ? swap(after) : after;
    return swap(before) + sameCase(found, forms[plural ? 1 : 0]) + adjective;
  });
}

/** "acessar X" is "aceder a X": the preposition contracts with the article. */
const AFTER_ACEDER: Record<string, string> = {
  o: "ao", a: "à", os: "aos", as: "às", um: "a um", uma: "a uma", seu: "ao seu",
  sua: "à sua", seus: "aos seus", suas: "às suas", este: "a este", esta: "a esta",
  estes: "a estes", estas: "a estas", esse: "a esse", essa: "a essa",
  esses: "a esses", essas: "a essas", dados: "a dados",
};
const ACCESS = new RegExp(
  `${START}(acessar|acesse)(\\s+(?:${Object.keys(AFTER_ACEDER).join("|")}))?${END}`,
  "giu",
);
const toAceder = (_all: string, verb: string, next: string | undefined) => {
  const form = sameCase(verb, verb.toLowerCase() === "acessar" ? "aceder" : "aceda");
  return next ? `${form} ${AFTER_ACEDER[next.trim().toLowerCase()]}` : form;
};

const SWAPS: ReadonlyArray<readonly [RegExp, string]> = [
  [word("contatos"), "contactos"],
  [word("contato"), "contacto"],
  [word("usu[áa]rios"), "utilizadores"],
  [word("usu[áa]rio"), "utilizador"],
  [word("usu[áa]rias"), "utilizadoras"],
  [word("usu[áa]ria"), "utilizadora"],
  [word("arquivos"), "ficheiros"],
  [word("arquivo"), "ficheiro"],
  [word("equipes"), "equipas"],
  [word("equipe"), "equipa"],
  [word("senhas"), "palavras-passe"],
  [word("senha"), "palavra-passe"],
  [word("celulares"), "telemóveis"],
  [word("celular"), "telemóvel"],
  [word("planilhas"), "folhas de cálculo"],
  [word("planilha"), "folha de cálculo"],
  [word("baixar"), "descarregar"],
  [word("baixe"), "descarregue"],
  [word("baixou"), "descarregou"],
  [word("baixad([oa]s?)"), "descarregad$1"],
  [word("baixando"), "a descarregar"],
  [word("gerenciar"), "gerir"],
  [word("gerencie"), "gira"],
  [word("gerencia"), "gere"],
  [word("gerenciam"), "gerem"],
  [word("gerenciad([oa]s?)"), "gerid$1"],
  [word("gerenciamento"), "gestão"],
  // "salvo" alone means "except"; after an auxiliary it is the participle.
  [new RegExp(`(?<=(?:foi|foram|ser|será|serão|ficou|está|estão|já|não)\\s)salv([oa]s?)${END}`, "giu"), "guardad$1"],
  [word("salv(ar|e|em|a|am|as|ou|ando|amos)"), "guard$1"],
  // cadastrar, cadastro, registrar, registro: the whole family loses the "r".
  [new RegExp(`${START}(re)?(?:cadastr|registr)(?=(?:o|os|a|am|as|ar|e|em|es|ou|ei|ad[oa]s?|ando|amos|amento|ável)${END})`, "giu"), "$1regist"],
];

export function toEuropeanPortuguese(text: string): string {
  let out = regender(text, "tela", ["ecrã", "ecrãs"], TO_MASCULINE);
  out = regender(out, "aplicativo", ["aplicação", "aplicações"], TO_FEMININE);
  out = out.replace(ACCESS, toAceder);
  for (const [pattern, replacement] of SWAPS) {
    out = out.replace(pattern, (match: string, group?: string) =>
      sameCase(match, replacement.replace("$1", typeof group === "string" ? group : "")),
    );
  }
  return out;
}
