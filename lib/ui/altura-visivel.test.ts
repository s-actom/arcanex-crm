import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAlturaVisivel } from "./altura-visivel";

/**
 * O TECLADO DO CELULAR, MEDIDO PELO `visualViewport`.
 *
 * A régua é a MAIOR altura já vista, não `innerHeight`: no Android com
 * `interactive-widget=resizes-content` o `innerHeight` encolhe junto com o
 * teclado, e no iOS ele não muda. Comparar com o maior valor visto vale nos dois.
 */

class ViewportFalso extends EventTarget {
  height = 844;
  width = 390;
  offsetTop = 0;
  scale = 1;
  mudar(parcial: Partial<Pick<ViewportFalso, "height" | "width" | "offsetTop" | "scale">>) {
    Object.assign(this, parcial);
    this.dispatchEvent(new Event("resize"));
  }
}

let vv: ViewportFalso;
let grosso = true;
/** A largura do layout (`documentElement.clientWidth`): só muda quando o aparelho gira. */
let larguraDoLayout = 390;

beforeEach(() => {
  vv = new ViewportFalso();
  grosso = true;
  larguraDoLayout = 390;
  vi.spyOn(document.documentElement, "clientWidth", "get").mockImplementation(() => larguraDoLayout);
  vi.stubGlobal("visualViewport", vv);
  vi.stubGlobal("screen", { width: 390, height: 844 });
  vi.stubGlobal(
    "matchMedia",
    (q: string) => ({ matches: q === "(pointer: coarse)" && grosso, media: q }) as MediaQueryList,
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function montar(ativo = true) {
  const el = document.createElement("div");
  const ref = { current: el };
  const hook = renderHook(({ a }) => useAlturaVisivel(ref, a), { initialProps: { a: ativo } });
  return { el, hook };
}

describe("useAlturaVisivel", () => {
  it("844 → 500 é teclado aberto; voltar a 844 fecha", () => {
    const { el, hook } = montar();
    expect(hook.result.current).toBe(false);
    expect(el.style.getPropertyValue("--vv-altura")).toBe("844px");

    act(() => vv.mudar({ height: 500, offsetTop: 120 }));
    expect(hook.result.current).toBe(true);
    expect(el.style.getPropertyValue("--vv-altura")).toBe("500px");
    expect(el.style.getPropertyValue("--vv-topo")).toBe("120px");

    act(() => vv.mudar({ height: 844, offsetTop: 0 }));
    expect(hook.result.current).toBe(false);
  });

  it("girar o aparelho zera a maior altura — paisagem não conta como teclado", () => {
    const { hook } = montar();
    larguraDoLayout = 844;
    act(() => vv.mudar({ width: 844, height: 390 }));
    expect(hook.result.current).toBe(false);
  });

  // O ZOOM DO SAFARI. Ampliada, a área visível encolhe em px de CSS nas DUAS
  // direções (largura e altura divididas pela escala) sem o layout mudar. A
  // régua compara em px de TELA (`height * scale`) e só zera quando a largura
  // do LAYOUT muda — não a do `visualViewport`, que o zoom também muda.
  it("zoom de 1,15 sem teclado não é teclado", () => {
    const { hook } = montar();
    act(() => vv.mudar({ scale: 1.15, width: 390 / 1.15, height: 844 / 1.15 }));
    expect(hook.result.current).toBe(false);
  });

  it("zoom de 1,5 (pinça) sem teclado não é teclado: a altura em px de CSS cai a 563, mas na tela segue 844", () => {
    const { hook } = montar();
    act(() => vv.mudar({ scale: 1.5, width: 390 / 1.5, height: 844 / 1.5 }));
    expect(hook.result.current).toBe(false);
  });

  it("zoom de 1,15 COM teclado é teclado aberto (o foco num campo de 14px no iPhone)", () => {
    const { hook } = montar();
    act(() => vv.mudar({ scale: 1.15, width: 390 / 1.15, height: 500 / 1.15, offsetTop: 120 }));
    expect(hook.result.current).toBe(true);
  });

  it("encolher pouco (barra do navegador recolhendo) não é teclado", () => {
    const { hook } = montar();
    act(() => vv.mudar({ height: 760 }));
    expect(hook.result.current).toBe(false);
  });

  it("inativo não escuta nem escreve nada", () => {
    const espiao = vi.spyOn(vv, "addEventListener");
    const { el, hook } = montar(false);
    expect(espiao).not.toHaveBeenCalled();
    expect(el.style.getPropertyValue("--vv-altura")).toBe("");
    expect(hook.result.current).toBe(false);
  });

  it("ponteiro fino (computador) não liga: encolher a janela não é teclado", () => {
    grosso = false;
    const { el, hook } = montar();
    act(() => vv.mudar({ height: 400 }));
    expect(hook.result.current).toBe(false);
    expect(el.style.getPropertyValue("--vv-altura")).toBe("");
  });

  it("desligar limpa as variáveis e devolve fechado", () => {
    const { el, hook } = montar();
    act(() => vv.mudar({ height: 500 }));
    expect(hook.result.current).toBe(true);
    hook.rerender({ a: false });
    expect(hook.result.current).toBe(false);
    expect(el.style.getPropertyValue("--vv-altura")).toBe("");
    expect(el.style.getPropertyValue("--vv-topo")).toBe("");
  });

  it("sem visualViewport (navegador antigo) fica fechado e sem variáveis — vale o 100dvh", () => {
    vi.stubGlobal("visualViewport", undefined);
    const { el, hook } = montar();
    expect(hook.result.current).toBe(false);
    expect(el.style.getPropertyValue("--vv-altura")).toBe("");
  });

  // Past `md` the conversation takes the whole screen only while its own field is
  // being typed in and the grid has no room left for it.
  describe("lying-down layer", () => {
    let dentro: HTMLTextAreaElement;
    let fora: HTMLInputElement;

    function montarNaPagina() {
      const el = document.createElement("div");
      dentro = document.createElement("textarea");
      fora = document.createElement("input");
      el.append(dentro, document.createElement("button"));
      document.body.append(fora, el);
      const ref = { current: el };
      renderHook(() => useAlturaVisivel(ref, true));
      return { el, camada: () => el.hasAttribute("data-camada-deitada") };
    }

    /** A phone lying down: 844x390, then the keyboard leaves `visivel`. */
    function deitar() {
      larguraDoLayout = 844;
      act(() => vv.mudar({ width: 844, height: 390 }));
    }

    afterEach(() => document.body.replaceChildren());

    it("opens with the focus in a field of the conversation, not in the list search", () => {
      const { camada } = montarNaPagina();
      deitar();
      act(() => fora.focus());
      act(() => vv.mudar({ height: 180 }));
      expect(camada()).toBe(false);
      act(() => dentro.focus());
      expect(camada()).toBe(true);
      act(() => fora.focus());
      expect(camada()).toBe(false);
    });

    it("a button taking the focus does not move the layer", () => {
      const { el, camada } = montarNaPagina();
      deitar();
      act(() => dentro.focus());
      act(() => vv.mudar({ height: 180 }));
      act(() => el.querySelector("button")!.focus());
      expect(camada()).toBe(true);
    });

    it.each([420, 400, 341])("stays closed with %ipx visible (a tablet)", (altura) => {
      const { camada } = montarNaPagina();
      larguraDoLayout = 1280;
      act(() => vv.mudar({ width: 1280, height: 800 }));
      act(() => dentro.focus());
      act(() => vv.mudar({ height: altura }));
      expect(camada()).toBe(false);
    });

    it("closes when the keyboard goes", () => {
      const { camada } = montarNaPagina();
      deitar();
      act(() => dentro.focus());
      act(() => vv.mudar({ height: 180 }));
      act(() => vv.mudar({ height: 390 }));
      expect(camada()).toBe(false);
    });

    it("rotating with the keyboard up: the height seen there is not the full one", () => {
      const { camada } = montarNaPagina();
      act(() => dentro.focus());
      act(() => vv.mudar({ height: 500 }));
      larguraDoLayout = 844;
      act(() => vv.mudar({ width: 844, height: 180 }));
      expect(camada()).toBe(true);
    });

    it("mounting with the keyboard already up (iOS keeps innerHeight) still detects it", () => {
      larguraDoLayout = 844;
      vv.height = 180;
      vi.stubGlobal("innerHeight", 390);
      const outro = document.createElement("input");
      document.body.append(outro);
      outro.focus();
      const { camada } = montarNaPagina();
      act(() => dentro.focus());
      expect(camada()).toBe(true);
    });

    // iPhone in Safari: rotating to portrait with the keyboard up leaves the old
    // width as the full height, more than 150px above what Safari ever shows.
    it("growing by the size of a keyboard means it closed, whatever was taken as full height", () => {
      const el = document.createElement("div");
      dentro = document.createElement("textarea");
      el.append(dentro);
      document.body.append(el);
      larguraDoLayout = 844;
      vv.height = 342;
      const ref = { current: el };
      const hook = renderHook(() => useAlturaVisivel(ref, true));
      act(() => dentro.focus());
      act(() => vv.mudar({ height: 140 }));
      larguraDoLayout = 390;
      act(() => vv.mudar({ width: 390, height: 330 }));
      expect(hook.result.current).toBe(true);
      act(() => vv.mudar({ height: 664 }));
      expect(hook.result.current).toBe(false);
    });

    it("never opens on a tablet, however little its keyboard leaves", () => {
      vi.stubGlobal("screen", { width: 1138, height: 712 });
      const { camada } = montarNaPagina();
      larguraDoLayout = 1138;
      act(() => vv.mudar({ width: 1138, height: 712 }));
      act(() => dentro.focus());
      act(() => vv.mudar({ height: 330 }));
      expect(camada()).toBe(false);
    });
  });
});
