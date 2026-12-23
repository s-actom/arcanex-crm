import { describe, expect, it } from "vitest";

import { decidirFecho, type FatosDoFecho } from "./fecho-do-turno";

const PEDIDO = [{ type: "text", body: "Quero saber do plano anual" }];
const CORTESIA = [{ type: "text", body: "Obrigado!" }];
const SINAIS = [
  "proibido",
  "comPessoa",
  "outroTurno",
  "casoCobre",
  "rascunho",
  "foraPorConfiguracao",
  "iaPodeResponder",
] as const;

/** Every combination of facts, with something asked, with a thank-you and with nothing pending. */
const TODAS: FatosDoFecho[] = [PEDIDO, CORTESIA, []].flatMap((pendentes) =>
  Array.from({ length: 2 ** SINAIS.length }, (_, n) => ({
    ...(Object.fromEntries(SINAIS.map((s, i) => [s, ((n >> i) & 1) === 1])) as Pick<FatosDoFecho, (typeof SINAIS)[number]>),
    pendentes,
    ditas: ["A sua encomenda segue amanhã."],
  })),
);
const quando = (condicao: (f: FatosDoFecho) => boolean) => {
  const casos = TODAS.filter(condicao);
  expect(casos.length).toBeGreaterThan(0);
  return new Set(casos.map(decidirFecho));
};
const pediu = (f: FatosDoFecho) => f.pendentes === PEDIDO;
const podeEscrever = (f: FatosDoFecho) => !f.proibido && !f.comPessoa;
/** Somebody, or a setting, already answers for this message. */
const coberto = (f: FatosDoFecho) => f.casoCobre || f.rascunho || f.foraPorConfiguracao;

describe("how a turn may end, over every combination of facts", () => {
  it("who may not be written to gets nothing: no reply, no notice, no handover", () => {
    expect(quando((f) => f.proibido)).toEqual(new Set(["fechar"]));
  });
  it("a conversation a person has is left alone", () => {
    expect(quando((f) => f.comPessoa)).toEqual(new Set(["fechar"]));
  });
  it("nothing pending closes", () => {
    expect(quando((f) => f.pendentes.length === 0)).toEqual(new Set(["fechar"]));
  });
  it("another turn that will read the message is waited for", () => {
    expect(quando((f) => podeEscrever(f) && f.pendentes.length > 0 && f.outroTurno)).toEqual(new Set(["adiar"]));
  });
  it("assisted mode never answers by itself while a draft waits, and calls nobody", () => {
    const r = quando((f) => f.rascunho);
    expect(r.has("responder")).toBe(false);
    expect(r.has("pessoa")).toBe(false);
  });
  it("a request nobody covers is answered by the AI or known by a person, never closed", () => {
    const orfao = (f: FatosDoFecho) => pediu(f) && podeEscrever(f) && !f.outroTurno && !coberto(f);
    expect(quando((f) => orfao(f) && f.iaPodeResponder)).toEqual(new Set(["responder"]));
    expect(quando((f) => orfao(f) && !f.iaPodeResponder)).toEqual(new Set(["pessoa"]));
  });
  it("a thank-you calls nobody and forces no reply", () => {
    const r = quando((f) => f.pendentes === CORTESIA);
    expect(r.has("responder")).toBe(false);
    expect(r.has("pessoa")).toBe(false);
  });
  it("every closing of a request has one of the five reasons", () => {
    for (const f of TODAS.filter((x) => pediu(x) && decidirFecho(x) === "fechar")) {
      expect(f.proibido || f.comPessoa || coberto(f)).toBe(true);
    }
  });
  it("a person is only called when the AI cannot answer", () => {
    for (const f of TODAS.filter((x) => decidirFecho(x) === "pessoa")) expect(f.iaPodeResponder).toBe(false);
  });
});
