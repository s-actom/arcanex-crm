/**
 * Regex + heuristics used by the handoff orchestrator (EPIC-06 wave 3).
 *
 * G1 — pedido humano explícito (PT-BR). As outras línguas: `person-request.ts`.
 * G4 — termos jurídicos / regulatórios (PT-BR). A ameaça, em qualquer língua: `legal-threat.ts`.
 * UNCERTAINTY — frases que sinalizam que o bot não tem confiança na resposta.
 *
 * Estes são heurísticos puros (regex / string matching). Mudanças aqui
 * impactam diretamente a taxa de handoff — toque com testes.
 */

/** Runs on the normalised message (`normalizeForMatch`): lower case and no accents. */
export const G1_REGEX =
  /\b(quero|preciso|posso)\s+(falar|conversar|atendimento|atendente|humano|pessoa|gente|alguem|operador|gerente)\b|\b(humano|atendente|operador)\s+por\s+favor\b|\bsai\s+do\s+bot\b|\bnao\s+(quero|gosto)\s+(de\s+)?(robo|bot|automatic\w*)\b/g;

/**
 * The legal words that used to be enough by themselves. Naming a lawyer is not a threat, so
 * they now need `GRIEVANCE` in the same message: a net under the rules of `legal-threat.ts`.
 */
export const G4_LEGAL_REGEX =
  /\b(procon|advogad\w*|processar|processo\s+judicial|justica|juiz\w*|reclame\s*aqui|denuncia\w*|orgao\s+regulador|defensoria|ministerio\s+publico)\b/;

/** "não quero processar ninguém": the net does not catch who says they will not. */
export const LEGAL_REFUSED =
  /\b(?:nao|nem|nunca|sem)\s(?:\w+\s){0,3}(?:procon|advogad|processar|justica|juiz|denuncia)/;

/** The customer says they were wronged. */
export const GRIEVANCE =
  /\b(golpe|golpistas?|estelionat\w*|fraude|enganad[oa]s?|enganaram|enganando|lesad[oa]s?|roubad[oa]s?|roubaram|roubo|ladroes|prejuizo|palhacada|descaso|desrespeito|absurdo|vergonha|meu dinheiro|meus direitos|danos morais|indeniza\w*|ja que (?:voces|vcs))\b/;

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
