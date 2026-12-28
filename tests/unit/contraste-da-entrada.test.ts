import { describe, expect, it } from "vitest";

import { ACENTO_DE_ACESSO } from "@/lib/branding";
import { razaoDeContraste } from "@/lib/branding/contraste";

/** The product accent of the sign-in screens (OUT-04): computed, not eyeballed. */
const cor = (token: string, tema: "claro" | "escuro") => {
  const prefixo = tema === "escuro" ? "dark:" : "";
  const achado = ACENTO_DE_ACESSO.split(" ").find((c) => c.startsWith(`${prefixo}[${token}:`));
  return achado!.slice(achado!.indexOf(":#") + 1, -1);
};
// --color-bg of each theme (app/globals.css).
const FUNDO = { claro: "#faf9f6", escuro: "#161510" };

describe.each(["claro", "escuro"] as const)("sign-in accent, %s", (tema) => {
  it.each([
    ["button label", "--color-accent-fg", "--color-accent"],
    ["button label on hover", "--color-accent-fg", "--color-accent-hover"],
    ["accent text on soft", "--color-accent", "--color-accent-soft"],
  ])("%s reaches 4.5:1", (_, frente, fundo) => {
    expect(razaoDeContraste(cor(frente, tema), cor(fundo, tema))).toBeGreaterThanOrEqual(4.5);
  });

  it("accent reaches 4.5:1 on the page", () => {
    expect(razaoDeContraste(cor("--color-accent", tema), FUNDO[tema])).toBeGreaterThanOrEqual(4.5);
  });

  // The focus ring is not set here: it is the theme's `--color-accent-500` (app/globals.css).
  it("the focus ring the theme paints reaches 3:1 on the page", () => {
    expect(razaoDeContraste("#67885d", FUNDO[tema])).toBeGreaterThanOrEqual(3);
  });
});
