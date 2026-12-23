import { describe, expect, it } from "vitest";

import { instrucaoDeIdioma, textoDoAssistente } from "@/lib/assistente-gerencial/textos";
import { DICIONARIO, traduzir } from "@/lib/i18n/dicionario";
import en from "@/lib/i18n/traducoes/en.json";

// A pt-PT organization must never read a Brazilian word, whether the phrase has its own
// entry in the variant catalog or falls back to the pt-BR source text.

/** Brazilian forms that have a different European word. "salvo" also means "except". */
const BRAZILIAN = new RegExp(
  `(?<![\\p{L}_/.\`])(?:${[
    "contatos?",
    "usu[áa]ri[oa]s?",
    "arquivos?",
    "telas?",
    "equipes?",
    "cadastr(?:o|os|ar|e|em|ado|ada|ados|adas|ando|ou)",
    "registr(?:o|os|ar|e|em|ado|ada|ados|adas|ando|ou|a|am)",
    "senhas?",
    "celular(?:es)?",
    "salvar",
    "baixar",
    "gerenci(?:ar|e|a|am|ado|amento)",
    "acess(?:ar|e)",
    "planilhas?",
    "aplicativos?",
  ].join("|")})(?![\\p{L}_])`,
  "iu",
);

const PHRASES = [...new Set([...Object.keys(DICIONARIO), ...Object.keys(en)])];
const placeholders = (s: string) => (s.match(/\{[^{}]*\}/g) ?? []).sort();

describe("pt-PT shows no Brazilian vocabulary", () => {
  it("reads enough phrases for the check to mean something", () => {
    expect(PHRASES.length).toBeGreaterThan(5_000);
    expect(PHRASES.filter((p) => BRAZILIAN.test(p)).length).toBeGreaterThan(500);
  });

  it("no translatable phrase keeps a Brazilian term", () => {
    const left = PHRASES.filter((p) => BRAZILIAN.test(traduzir(p, "pt-PT").replace(/\{+[^{}]*\}+/g, "")));
    expect(left.slice(0, 10), `${left.length} phrases still Brazilian`).toEqual([]);
  });

  it("placeholders survive", () => {
    const broken = PHRASES.filter(
      (p) => placeholders(p).join() !== placeholders(traduzir(p, "pt-PT")).join(),
    );
    expect(broken.slice(0, 10)).toEqual([]);
  });

  it.each([
    ["Contatos", "Contactos"],
    ["Salve a senha do usuário", "Guarde a palavra-passe do utilizador"],
    ["Abra na tela de uma nova tela", "Abra no ecrã de um novo ecrã"],
    ["Esta tela mostra a planilha", "Este ecrã mostra a folha de cálculo"],
    ["Conecte o aplicativo no celular", "Conecte a aplicação no telemóvel"],
    ["Os aplicativos conectados", "As aplicações ligadas"],
    ["Cadastrado pela equipe", "Registado pela equipa"],
    ["Acesse o painel para acessar a sala", "Aceda ao painel para aceder à sala"],
    ["Este compromisso mudou enquanto a tela estava aberta. Atualize a página e tente de novo.", "Este compromisso mudou enquanto o ecrã estava aberto. Atualize a página e tente de novo."],
  ])("agreement follows the European word: %s", (source, european) => {
    expect(traduzir(source, "pt-PT")).toBe(european);
  });

  it("the other languages are untouched", () => {
    expect(traduzir("Salve a senha do usuário", "pt-BR")).toBe("Salve a senha do usuário");
    expect(traduzir("Frase sem tradução na tela", "es")).toBe("Frase sem tradução na tela");
  });
});

describe("the management assistant follows the same vocabulary", () => {
  it("falls back through the same conversion and asks the model for European Portuguese", () => {
    expect(textoDoAssistente("Salve a senha do usuário", "pt-PT")).toBe("Guarde a palavra-passe do utilizador");
    expect(instrucaoDeIdioma("pt-PT")).toMatch(/português europeu/);
    expect(instrucaoDeIdioma("pt-BR")).toMatch(/português brasileiro/);
  });
});
