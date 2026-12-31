import { describe, expect, it } from "vitest";

import { registarGravacao, versaoAtual } from "./versao-da-ligacao";

describe("the version of a connection after this tab wrote to it", () => {
  it("moves on for the other list, never for the list that was written", () => {
    registarGravacao("a", "receitas", "v1", "v2");
    expect(versaoAtual("a", "v1", "fontes")).toBe("v2");
    expect(versaoAtual("a", "v1", "receitas")).toBe("v1");
  });

  it("stops at the first write of the same list in a chain", () => {
    registarGravacao("b", "fontes", "v1", "v2");
    registarGravacao("b", "receitas", "v2", "v3");
    expect(versaoAtual("b", "v1", "receitas")).toBe("v2");
    expect(versaoAtual("b", "v2", "fontes")).toBe("v3");
    expect(versaoAtual("b", "v1")).toBe("v3");
  });

  it("does not mix connections that share a timestamp", () => {
    registarGravacao("c", "fontes", "v1", "v2");
    expect(versaoAtual("d", "v1", "receitas")).toBe("v1");
  });
});
