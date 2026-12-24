"use client";

import { useEffect, useState, type RefObject } from "react";

/**
 * Quanto a área visível precisa ficar abaixo da maior já vista para contar
 * como teclado. A barra de endereço do Safari recolhendo muda ~80px; o teclado
 * mais baixo do iPhone tira ~260px.
 */
export const ENCOLHIMENTO_DO_TECLADO = 150;

/**
 * Visible height under which the two-column Inbox has no room for the message
 * box. A phone lying down keeps ~150-250px above its keyboard; a tablet keeps
 * 400px or more.
 */
export const ALTURA_DA_CAMADA_DEITADA = 340;

/** A screen whose short side reaches this is a tablet: it never gets the layer. */
const LADO_DE_TABLET = 600;

/** Controls that bring up the virtual keyboard. */
const CAMPO =
  "textarea, [contenteditable='true'], input:not([type='checkbox'], [type='radio'], [type='button'], [type='submit'], [type='file'])";

/**
 * O TECLADO VIRTUAL, MEDIDO ENQUANTO HÁ CONVERSA ABERTA NO CELULAR (F2 da ADR-0006).
 *
 * Escreve `--vv-altura` e `--vv-topo` direto no `style` do elemento — e não em
 * estado de React: o `scroll` do `visualViewport` dispara a cada quadro da
 * animação do teclado no iOS, e cada estado novo re-renderizaria o Inbox
 * inteiro. Só `tecladoAberto` é estado, e só muda quando vira.
 *
 * A régua é a MAIOR altura já vista, zerada quando a largura muda (rotação):
 * no Android com `interactive-widget=resizes-content` o `innerHeight` encolhe
 * junto com o teclado, e no iOS (que ignora `interactive-widget`) não muda.
 *
 * Imune ao zoom do Safari: ampliada, a área visível encolhe em px de CSS nas
 * duas direções sem o layout mudar. Por isso a altura é comparada em px de
 * TELA (`height * scale`) e a rotação é lida na largura do LAYOUT
 * (`documentElement.clientWidth`), não na do `visualViewport` — que o zoom
 * também muda, e que zerava a régua justo no foco que abre o teclado.
 *
 * Só liga com ponteiro grosso, lido aqui dentro (sem divergência de
 * hidratação): no computador, abrir o DevTools embaixo encolhe a janela do
 * mesmo jeito, e isso não pode esconder as ações da conversa.
 *
 * Sem `visualViewport` nada é escrito, e quem lê as variáveis cai no `100dvh`.
 *
 * It also sets `data-camada-deitada` on the element (same reason as the CSS
 * variables: no React state) when the keyboard is up, the field being typed in
 * is inside the element and less than `ALTURA_DA_CAMADA_DEITADA` is visible.
 * Only a field moves it: a button or a menu taking the focus does not.
 */
export function useAlturaVisivel(alvo: RefObject<HTMLElement | null>, ativo: boolean): boolean {
  const [tecladoAberto, setTecladoAberto] = useState(false);

  useEffect(() => {
    const elemento = alvo.current;
    const vv = window.visualViewport;
    if (!ativo || !elemento || !vv) return;
    if (!window.matchMedia?.("(pointer: coarse)").matches) return;

    const raiz = document.documentElement;
    let maior = 0;
    let largura = raiz.clientWidth;
    let digitandoAqui = false;
    let menor = Infinity;
    const medir = (): boolean => {
      const foco = document.activeElement;
      const campo = foco?.matches(CAMPO) ?? false;
      if (campo) digitandoAqui = elemento.contains(foco);
      if (raiz.clientWidth !== largura) {
        // Rotated with a field focused: what is visible now already has the
        // keyboard taken out. The old width is the new full height.
        maior = campo ? largura : 0;
        largura = raiz.clientWidth;
        menor = Infinity;
      }
      const naTela = vv.height * vv.scale;
      // Same when mounting with the keyboard up: iOS keeps `innerHeight` full.
      maior = Math.max(maior, naTela, campo ? window.innerHeight : 0);
      menor = Math.min(menor, naTela);
      // Grown by a whole keyboard: it closed, and this is the full height, whatever
      // the estimate above said.
      if (naTela - menor >= ENCOLHIMENTO_DO_TECLADO) maior = menor = naTela;
      elemento.style.setProperty("--vv-altura", `${vv.height}px`);
      elemento.style.setProperty("--vv-topo", `${vv.offsetTop}px`);
      const aberto = naTela < maior - ENCOLHIMENTO_DO_TECLADO;
      elemento.toggleAttribute(
        "data-camada-deitada",
        aberto &&
          digitandoAqui &&
          naTela <= ALTURA_DA_CAMADA_DEITADA &&
          Math.min(window.screen.width, window.screen.height) < LADO_DE_TABLET,
      );
      return aberto;
    };
    const aoMudar = () => setTecladoAberto(medir());

    // A primeira medida só registra a régua: com ela a altura é a maior vista.
    medir();
    vv.addEventListener("resize", aoMudar);
    vv.addEventListener("scroll", aoMudar);
    document.addEventListener("focusin", aoMudar);
    return () => {
      vv.removeEventListener("resize", aoMudar);
      vv.removeEventListener("scroll", aoMudar);
      document.removeEventListener("focusin", aoMudar);
      elemento.removeAttribute("data-camada-deitada");
      elemento.style.removeProperty("--vv-altura");
      elemento.style.removeProperty("--vv-topo");
      setTecladoAberto(false);
    };
  }, [alvo, ativo]);

  return tecladoAberto;
}
