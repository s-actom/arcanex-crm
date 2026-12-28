import { afterEach, describe, expect, it, vi } from "vitest";

import { SPINNING_DEFAULTS } from "@/lib/agent-engine/spinning/defaults";
import { decideSpinning, hashNormalized, normalizeCopy } from "@/lib/agent-engine/spinning/engine";
import { textoDoAviso, type MotivoDoAviso } from "@/lib/escalacao/aviso-ao-lead";
import type { QuemPodeAssumir } from "@/lib/escalacao/disponibilidade";
import { IDIOMAS } from "@/lib/i18n/idiomas";

/**
 * The customer reads the handover notice in the language of the company, in every language the
 * product has. English, European Portuguese and Chinese companies used to send it in Brazilian
 * Portuguese.
 */
const REASONS: MotivoDoAviso[] = [
  "pediu_humano",
  "suspeita_de_opt_out",
  "orcamento_de_ia",
  "teto_do_visitante_anonimo",
  "outro",
];
const TEAM: Array<[string, QuemPodeAssumir | null]> = [
  ["unknown", null],
  ["nobody configured", { disponiveis: 0, total: 0 }],
  ["out of hours", { disponiveis: 0, total: 3 }],
  ["somebody free", { disponiveis: 2, total: 3 }],
];
const LEADS = Array.from({ length: 60 }, (_, i) => `lead-${i}`);
const all = (locale: string | null) =>
  REASONS.flatMap((reason) => TEAM.flatMap(([, who]) => LEADS.map((lead) => textoDoAviso(reason, who, lead, locale))));

/** Words that give each language away, and the ones that belong to another. */
const OWN: Record<string, [RegExp, RegExp]> = {
  "pt-BR": [/você|\b(seu|sua|te|equipe|time|atendente|automátic[oa]s?)\b/i, /\bequipa\b|\bconsigo\b|registado/i],
  "pt-PT": [/\b(lhe|equipa|consigo|seu|sua|colega|automátic[oa]s?)\b/i, /\b(você|equipe|time|te)\b|registrad|registrei|atendente/i],
  en: [/\b(you|your|team|staff)\b/i, /\b(você|seu|equipe|equipa|uma?|tu|votre)\b/i],
  es: [/\b(tu|te|contigo|equipo|automátic[oa]s)\b/i, /\b(você|seu|equipe|equipa|vous)\b/i],
  fr: [/\b(vous|votre|automatiques?|conversation|une personne)\b/i, /\b(você|seu|equipe|equipa|you)\b/i],
  nl: [/\b(u|uw|collega|gesprek|verzoek|bericht|berichten)\b/i, /\b(você|seu|equipe|equipa|you|your|vous|votre)\b/i],
  tr: [/ekib|ekip|siz|otomatik/i, /\b(você|seu|equipe|equipa|you)\b/i],
  "zh-CN": [/[您团队]/, /[a-zà-ü]/i],
};
const LOCALES = Object.keys(OWN);

it("covers every language a company can choose, and the ones being finished", () => {
  expect(LOCALES).toEqual(expect.arrayContaining([...IDIOMAS, "tr", "zh-CN"]));
});

describe.each(LOCALES)("%s", (locale) => {
  const [own, foreign] = OWN[locale]!;

  it("every notice is in that language, and in no other", () => {
    const texts = [...new Set(all(locale))];
    expect(texts.filter((t) => !own.test(t))).toEqual([]);
    expect(texts.filter((t) => foreign.test(t))).toEqual([]);
    expect(texts.filter((t) => t.includes("—"))).toEqual([]);
  });

  it("shares no notice with another language", () => {
    const mine = new Set(all(locale));
    for (const other of LOCALES.filter((l) => l !== locale)) expect(all(other).filter((t) => mine.has(t))).toEqual([]);
  });

  it("the three wordings of each notice are different enough not to be held as repeated", () => {
    for (const reason of REASONS) {
      for (const [state, who] of TEAM) {
        const texts = [...new Set(LEADS.map((lead) => textoDoAviso(reason, who, lead, locale)))];
        expect(texts.length, `${reason}/${state}`).toBeGreaterThanOrEqual(3);
        // Two copies of one wording already in the window: the others must still go out.
        for (const sent of texts) {
          const copy = { normalizedText: normalizeCopy(sent), normalizedHash: hashNormalized(normalizeCopy(sent)) };
          for (const candidate of texts.filter((t) => t !== sent)) {
            const verdict = decideSpinning({ candidate, window: [copy, copy], knobs: SPINNING_DEFAULTS });
            expect(verdict.allow, `${sent} / ${candidate}`).toBe(true);
          }
        }
      }
    }
  });

  it("the state of the team changes the ending, and whoever asked to stop is not told to wait", () => {
    for (const reason of REASONS.filter((r) => r !== "suspeita_de_opt_out")) {
      expect(new Set(TEAM.slice(1).map(([, who]) => textoDoAviso(reason, who, "lead-1", locale))).size).toBe(3);
    }
    expect(new Set(TEAM.map(([, who]) => textoDoAviso("suspeita_de_opt_out", who, "lead-1", locale))).size).toBe(1);
  });
});

describe("which language a locale gets", () => {
  it.each([
    ["en-GB", "en"],
    ["EN", "en"],
    ["pt-pt", "pt-PT"],
    ["pt", "pt-BR"],
    ["pt-AO", "pt-BR"],
    ["es-MX", "es"],
    ["fr-CA", "fr"],
    ["zh", "zh-CN"],
    ["zh-Hans-CN", "zh-CN"],
  ])("%s reads %s", (locale, language) => {
    expect(all(locale)).toEqual(all(language));
  });
});

describe("in a real installation, whose default language is English", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each(["de", "", null])("a locale without phrases of its own (%j) reads the product default, not Portuguese", async (locale) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const installed = await import("@/lib/escalacao/aviso-ao-lead");
    expect(installed.textoDoAviso("outro", null, "lead-1", locale)).toBe(textoDoAviso("outro", null, "lead-1", "en"));
    expect(installed.textoDoAviso("outro", null, "lead-1", "pt-BR")).toBe(textoDoAviso("outro", null, "lead-1", "pt-BR"));
  });
});
