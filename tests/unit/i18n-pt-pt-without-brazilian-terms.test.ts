import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { instrucaoDeIdioma, textoDoAssistente } from "@/lib/assistente-gerencial/textos";
import { DICIONARIO, traduzir } from "@/lib/i18n/dicionario";
import en from "@/lib/i18n/traducoes/en.json";

// pt-PT is a fixed catalog (no runtime conversion). A phrase with Brazilian wording and no
// entry, or an entry that kept it, fails here instead of reaching the screen.

/**
 * Only forms European Portuguese does not use. Left out on purpose: "salvo" (except),
 * "arquivo"/"arquivar" (archive), "baixar" (lower) and "excluir" (exclude), also European.
 */
const BRAZILIAN = new RegExp(
  `(?<![\\p{L}_/.\`-])(?:${[
    "contatos?",
    "contat(?:ar|e|em|ou|ando)",
    "usu[áa]ri[oa]s?",
    "telas?",
    "equipes?",
    "cadastr\\p{L}*",
    "registr(?:o|os|ar|e|em|ado|ada|ados|adas|ando|ou|a|am)",
    "senhas?",
    "celular(?:es)?",
    "salv(?:ar|e|em|a|am|as|os|ou|ando)",
    "gerenci\\p{L}*",
    "acess(?:ar|e|ou|ando)",
    "planilhas?",
    "aplicativos?",
    "compartilh\\p{L}*",
    "delet\\p{L}*",
    "abas?",
    "você",
    "roteador(?:es)?",
    "roteamento",
    "status",
    "enxerg\\p{L}*",
    "conv[êe]nios?",
    "pare(?:ar|amento|ad[oa]s?|ando|ie)",
    "escane\\p{L}*",
    "criptograf\\p{L}*",
    "(?:foi|foram|ser|sido|está|estão|já|convite|pedido) aceitos?",
    "Montevidéu",
    "sutil",
    // Progressive with gerund: European Portuguese says "está a enviar".
    "(?:est(?:á|ão|ou|amos|ava|avam|ar|ará|arão|eja|ejam|iver)|fic(?:a|am|ou|ar|ará)|continu(?:a|am|ar|ará|ou)) (?!quando)\\p{L}+(?:ando|endo|indo)",
  ].join("|")})(?![\\p{L}_-])`,
  "iu",
);

const PHRASES = [...new Set([...Object.keys(DICIONARIO), ...Object.keys(en)])];
const known = new Set(PHRASES);
/** Placeholders, code spans, URLs and Meta's own menu name are identifiers, not wording. */
const wording = (s: string) => s.replace("Usuários do sistema", "").replace(/\{+[^{}]*\}+|`[^`]*`|https?:\/\/\S+/g, "");
const placeholders = (s: string) => (s.match(/\{\{?[A-Za-z_][A-Za-z0-9_]*\}?\}/g) ?? []).sort();
const HOW_TO_FIX =
  "add the pt-PT wording: put {id: {br, en}} in <dir>/lotes/lote-N.json, {id: text} in " +
  "<dir>/feitos/lote-N.json and run: pnpm tsx scripts/i18n/juntar-pt-pt.ts --entrada <dir>";

describe("pt-PT shows no Brazilian vocabulary", () => {
  it("reads enough phrases for the check to mean something", () => {
    expect(PHRASES.length).toBeGreaterThan(5_000);
    expect(PHRASES.filter((p) => BRAZILIAN.test(p)).length).toBeGreaterThan(500);
  });

  it("no translatable phrase keeps a Brazilian term", () => {
    const left = PHRASES.filter((p) => BRAZILIAN.test(wording(traduzir(p, "pt-PT"))));
    expect(left.map((p) => traduzir(p, "pt-PT")), `${left.length} phrases still Brazilian; ${HOW_TO_FIX}`).toEqual([]);
  });

  it("placeholders survive", () => {
    const broken = PHRASES.filter(
      (p) => placeholders(p).join() !== placeholders(traduzir(p, "pt-PT")).join(),
    );
    expect(broken.slice(0, 10)).toEqual([]);
  });

  it("a button or menu quoted in a phrase is quoted as it appears on screen", () => {
    const quoted = /“([^”]{2,60})”|"([^"]{2,60})"|«([^»]{2,60})»|\*\*([^*]{2,60})\*\*/g;
    const wrong: string[] = [];
    for (const phrase of PHRASES) {
      for (const match of phrase.matchAll(quoted)) {
        const name = match.slice(1).find(Boolean)!;
        // A lone lowercase word in quotes is a key or a value, not a button.
        if (/^[a-z_]+$/.test(name)) continue;
        if (known.has(name) && !traduzir(phrase, "pt-PT").includes(traduzir(name, "pt-PT"))) {
          wrong.push(`«${name}» is «${traduzir(name, "pt-PT")}», phrase says: ${traduzir(phrase, "pt-PT")}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it.each([
    "Ana Tela",
    "João Senha",
    "Rua Salve Rainha",
    "Perdi a senha do celular, podem salvar o arquivo? Enviem para contato@loja.com",
    "https://loja.com/contato?tela=1",
  ])("what a customer or the company typed arrives intact: %s", (typed) => {
    expect(traduzir(typed, "pt-PT")).toBe(typed);
    expect(textoDoAssistente(typed, "pt-PT")).toBe(typed);
  });

  // One Portuguese word, two senses: the screen decides, so these stay as written.
  it.each([
    ["Ligar", "Ligar"], // phones a lead and switches a rule on
    ["Ligando…", "A ligar…"],
    ["Ligando", "A ligar"],
    ["Ligação", "Ligação"], // a call, and the link between two automation steps
  ])("%s reads %s", (source, european) => {
    expect(traduzir(source, "pt-PT")).toBe(european);
  });

  it.each(["Pedidos", "pedidos", "Pedidos recentes", "PEDIDOS RECENTES", "Sem pedidos.", "reservas e pedidos"])(
    "a commerce order is an encomenda: %s",
    (source) => {
      expect(traduzir(source, "pt-PT")).toMatch(/encomendas/i);
    },
  );

  it.each(["solicitação", "solicitações", "solicitações críticas", "Ajuste os filtros para ver solicitações."])(
    "a data request is a pedido: %s",
    (source) => {
      expect(traduzir(source, "pt-PT")).toMatch(/pedidos?/);
      expect(traduzir(source, "pt-PT")).not.toMatch(/solicita/);
    },
  );

  it.each([
    ["Associando…", "A associar…"],
    ["Ativando…", "A ativar…"],
    ["Ativando", "A ativar"],
  ])("a button that does not phone has its own waiting text: %s", (source, european) => {
    expect(traduzir(source, "pt-PT")).toBe(european);
    for (const idioma of ["en", "es", "fr"] as const) {
      expect(traduzir(source, idioma), idioma).not.toBe(source);
    }
    // tr and zh-CN are not served yet, so `traduzir` does not load them: read the files.
    for (const idioma of ["tr", "zh-CN"]) {
      const catalog = JSON.parse(readFileSync(`lib/i18n/traducoes/${idioma}.json`, "utf8"));
      expect(catalog[source], idioma).toBeTruthy();
    }
  });

  it.each([
    "components/kanban/ContatoDoNegocio.tsx",
    "components/voice/PainelDeChamadaDeVoz.tsx",
    "app/app/ai/providers/_components/CartaoDoJev.tsx",
    "components/connections/GruposSheet.tsx",
  ])("%s does not borrow the phone call's waiting text", (file) => {
    expect(readFileSync(file, "utf8")).not.toMatch(/t\("Ligando…?"\)/);
  });

  it.each([
    ["en", "Calling…"],
    ["es", "Llamando…"],
  ] as const)("the call button says it is calling in %s", (idioma, text) => {
    expect(traduzir("Ligando…", idioma)).toBe(text);
  });

  it("the other languages are untouched", () => {
    expect(traduzir("Salve a senha do usuário", "pt-BR")).toBe("Salve a senha do usuário");
    expect(traduzir("Frase sem tradução na tela", "es")).toBe("Frase sem tradução na tela");
  });

  it("the management assistant asks the model for European Portuguese", () => {
    expect(instrucaoDeIdioma("pt-PT")).toMatch(/português europeu/);
    expect(instrucaoDeIdioma("pt-BR")).toMatch(/português brasileiro/);
  });
});
