/**
 * What a handover sends of a message that was held back (`texto-retido.ts`): the answer always, once,
 * and nothing that the AI can no longer keep.
 */
import { describe, expect, it } from "vitest";

import { frasesDe, juntar, oQueSai, semPerguntas } from "@/lib/agent-engine/agent/texto-retido";

const sai = (texto: string) => {
  const r = oQueSai(texto);
  return [r.texto, r.anuncia];
};

/** Per language: an answer, a person who comes, the same person told as done, and with a time, a yes asked for, a question. */
const LINGUAS = [
  ["pt-PT", "O plano anual custa 99,90 euros.", "Vou pedir a alguém da equipa que veja a fatura.", "Já passei a fatura à equipa.", "Alguém da equipa responde-lhe em 10 minutos.", ", pode ser?", "Posso ajudar em mais alguma coisa?"],
  ["pt-BR", "O plano anual custa R$ 1.250,00.", "Vou chamar alguém da equipe para ver a fatura.", "Encaminhei a fatura para o gerente.", "Alguém da equipe te liga hoje.", ", ok?", "Quer que eu reserve?"],
  ["en", "The yearly plan is 100.50 euros.", "I'll pass this on to our team.", "I've already told our team.", "Someone from our team will call you today.", ", all right?", "Can I help with anything else?"],
  ["es", "El plan anual cuesta 100 euros.", "Voy a pasar tu consulta al equipo.", "Ya he pasado tu consulta al equipo.", "Alguien del equipo te llamará en 10 minutos.", ", ¿vale?", "¿Puedo ayudarte en algo más?"],
  ["fr", "Le forfait annuel coûte 100 euros.", "Je transmets votre demande à l'équipe.", "J'ai transmis votre demande à l'équipe.", "Quelqu'un de l'équipe vous appellera aujourd'hui.", ", d'accord ?", "Puis-je vous aider pour autre chose ?"],
  ["tr", "Yıllık plan 100 euro.", "Talebinizi ekibimize iletiyorum.", "Talebinizi ekibimize ilettim.", "Ekibimizden biri bugün sizi arayacak.", ", tamam mı?", "Size başka bir konuda yardımcı olabilir miyim?"],
  ["zh", "年费是100欧元。", "我帮您转接人工客服。", "我已经转给同事了。", "同事会在10分钟内联系您。", "，好吗？", "还需要别的帮助吗？"],
] as const;

describe.each(LINGUAS)("%s", (_lingua, resposta, pessoa, feita, comPrazo, confirma, pergunta) => {
  const comConfirma = (t: string) => t.replace(/[.。]$/, confirma);
  it.each([
    ["the answer and the person", `${resposta} ${pessoa}`, [`${resposta} ${pessoa}`, true]],
    ["and a question", `${resposta} ${pessoa} ${pergunta}`, [`${resposta} ${pessoa}`, true]],
    ["and a yes asked for", `${resposta} ${comConfirma(pessoa)}`, [`${resposta} ${pessoa}`, true]],
    ["the answer inside the question", comConfirma(resposta), [resposta, false]],
    ["the question first", `${pergunta} ${resposta}`, [resposta, false]],
    ["the person told as done", `${resposta} ${feita}`, [resposta, false]],
    ["the person told with a time", `${resposta} ${comPrazo}`, [resposta, false]],
    ["only a question", pergunta, ["", false]],
  ])("%s", (_caso, texto, esperado) => {
    expect(sai(texto)).toEqual(esperado);
  });
});

describe("what goes with the sentence that is cut", () => {
  it.each([
    ["O plano custa 100 euros e já passei a fatura para a equipe, que te liga em 10 minutos.", "O plano custa 100 euros."],
    ["Como combinado, o plano custa 100 euros, quer que eu reserve?", "Como combinado, o plano custa 100 euros."],
    ["O plano custa 100 euros. Já mandamos para o gerente. Ele te liga hoje.", "O plano custa 100 euros."],
    ["O mensal custa 10 euros, e amanhã volto a falar com você.", "O mensal custa 10 euros."],
    ["O plano custa 100 euros. Retomamos daqui a duas horas.", "O plano custa 100 euros."],
    ["Para o plano anual, quantas pessoas são?", ""],
    ["Quer o anual, o mensal, ou o semanal?", ""],
  ])("%s", (texto, esperado) => {
    expect(oQueSai(texto).texto).toBe(esperado);
  });

  it("a time that is the answer stays, and so do the paragraphs, the list and the link", () => {
    const texto = "A entrega chega hoje às 10:30.\n\n1. O anual custa 100 euros.\n2. O mensal custa 10.\n\nhttps://loja.example/a?b=1";
    expect(oQueSai(`${texto}\n\nPosso ajudar em algo mais? 😊`).texto).toBe(texto);
  });
});

describe("said once", () => {
  it("what the customer already read does not leave again, and another price does", () => {
    const lidos = ["Olá! O plano anual custa 100 euros, ok?"];
    expect(oQueSai("O plano anual custa 100 euros. Vou chamar o gerente.", { lidos }).texto).toBe("Vou chamar o gerente.");
    expect(oQueSai("O plano anual custa 10 euros.", { lidos }).texto).toBe("O plano anual custa 10 euros.");
    expect(oQueSai("O plano custa 100.", { lidos: ["O plano custa 100,50 euros."] }).texto).toBe("O plano custa 100.");
    expect(oQueSai("O plano anual custa 100 euros. Vou chamar o gerente.", { jaAnunciou: true })).toEqual({
      texto: "O plano anual custa 100 euros.",
      anuncia: false,
    });
  });

  it("two held texts leave as one: nothing is lost, and the person is told once", () => {
    const resposta = "O plano anual custa 100 euros.";
    expect(juntar(`${resposta} Vou chamar o gerente.`, "Vou pedir ajuda ao responsável da equipe.")).toBe(
      `${resposta}\n\nVou pedir ajuda ao responsável da equipe.`,
    );
    expect(juntar(resposta, `Olá! ${resposta} Vou chamar o gerente.`)).toBe(`Olá! ${resposta} Vou chamar o gerente.`);
  });

  it("the notice of the call loses its questions only", () => {
    expect(semPerguntas("Já passei para a equipe. Mais alguma coisa?")).toBe("Já passei para a equipe.");
    expect(frasesDe("O Sr. João atende às 10. Até já! 🙂")).toEqual(["O Sr. João atende às 10. ", "Até já! 🙂"]);
  });
});
