import { describe, expect, it } from "vitest";

import { CHECKPOINT_INSTRUCTION, instrucaoDeFechamento, parseCheckpointText } from "@/lib/agent-engine/agent/abertura/checkpoint";
import { instrucaoDeDeclaracao } from "@/lib/agent-engine/agent/declaracao";
import { IDIOMAS } from "@/lib/i18n/idiomas";

/**
 * At the close of each turn the model also says whether the customer is waiting for a person:
 * they asked for somebody, or they were told that somebody would take over. It is one yes or no,
 * it works in any language, and a model that leaves it out or gets it wrong never fails the turn.
 */
const close = (declaracao: unknown) =>
  parseCheckpointText(JSON.stringify({ rolling_summary: "x", declaracao })).declaracao;

describe("the close of the turn says whether the customer is waiting for a person", () => {
  it.each([true, false])("%s reaches the declaration as it was said", (said) => {
    expect(close({ espera_humano: said })?.espera_humano).toBe(said);
  });

  it("a yes written as text is still a yes", () => {
    expect(close({ espera_humano: "true" })?.espera_humano).toBe(true);
  });

  it("a model that does not send the field closes the turn as before", () => {
    const declared = close({ nada_a_declarar: true });
    expect(declared).toEqual({ intencoes: [], promessas: [], nada_a_declarar: true });
  });

  it.each([null, "talvez", 3, {}, []])("a wrong value (%j) means it was not said, and the rest is kept", (wrong) => {
    const declared = close({ espera_humano: wrong, promessas: [{ o_que: "ligar", prazo: null }] });
    expect(declared?.espera_humano).toBeUndefined();
    expect(declared?.promessas).toHaveLength(1);
  });

  it.each([...IDIOMAS])("%s: the instruction asks for it, by the name the parser reads", (idioma) => {
    expect(instrucaoDeFechamento(idioma).match(/"espera_humano"/g)?.length).toBeGreaterThanOrEqual(2);
    if (idioma !== "pt-BR") expect(instrucaoDeDeclaracao(idioma)).not.toBe(instrucaoDeDeclaracao("pt-BR"));
  });

  it("the instruction covers both ways of waiting: they asked, or we said somebody would come", () => {
    expect(CHECKPOINT_INSTRUCTION).toMatch(/pediu para falar com alguém da equipe/);
    expect(CHECKPOINT_INSTRUCTION).toMatch(/você disse que alguém da equipe/);
  });
});
