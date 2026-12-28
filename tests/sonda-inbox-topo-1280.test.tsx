/**
 * SONDA — quanto o TOPO da lista do Inbox ocupa, medido com `getBoundingClientRect`
 * em browser real. Recorte do #6667 (auditoria de design, G1 e G2).
 *
 * ## Por que browser
 *
 * O jsdom não tem motor de layout: `h-9`, `flex-nowrap`, `overflow-x-auto` e um
 * chip de 32 px só dizem o que valem quando alguém calcula a caixa. Medir
 * altura no jsdom devolve zero e o teste passa feliz — o pior falso verde.
 *
 * A medição usa as DUAS coisas reais: o DOM que o `InboxFilters` renderiza
 * (jsdom + testing-library, com os mesmos dublês de `inbox-filters-scope.test.tsx`)
 * injetado numa página, e o CSS que o Tailwind compila de `app/globals.css` —
 * mais a fonte real (`app/fonts/atkinson-hyperlegible-400-*.woff2`), porque a
 * altura do rótulo é a da fonte. O que NÃO é real é a coluna ao redor: ela é
 * uma `div` de largura fixa, não o grid do Inbox — o número que importa (a
 * coluna da lista, 240–520 px) é o mesmo.
 *
 * ## O que ela mediu (Chromium real, CSS do produto, fonte real, 4 seletores)
 *
 *                    coluna 240   272   300   380
 *   origin/main         325      325   287   249   ← topo do InboxFilters
 *   com o recorte       241      241   203   165   (−84 px, com a fila a rolar por dentro)
 *   abas (inalteradas)  144      144   106    68
 *   campo de busca      216      248   276   356   (igual antes e depois)
 *
 * O que esta sonda NÃO mede: a faixa «Iniciar conversa» (que mora no
 * `BotaoIniciarConversa`, 44 px que saem do topo) e a linha «Ordem:» (que mora
 * no `InboxLayout`: 45 px → 35 px, −10). Esses dois estão no corpo do PR a
 * partir das classes, e a barra de ações do `InboxLayout` continua com o teto
 * de 45 % em altura curta testado em `unit`.
 *
 * ## LIGA NA BANCADA, NÃO NO CI
 *
 * Exige Chromium (`CHROME_BIN` ou um dos caminhos conhecidos) e compila o
 * Tailwind inteiro. O gate é uma variável de ambiente — a suíte unitária do CI
 * não tem browser:
 *
 *   SONDA_TOPO_INBOX=1 pnpm exec vitest run tests/sonda-inbox-topo-1280.test.tsx
 *
 * Sem a variável o arquivo roda e REPORTA que não mediu nada — não confunde
 * "pulado" com "passou". A catraca barata que roda no CI é
 * `tests/unit/inbox-toque-e-filtros.test.tsx`; esta sonda é a medição.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { chromium, type Browser } from "@playwright/test";

import { InboxFilters, type InboxFiltersValue } from "@/components/inbox/InboxFilters";

import en from "@/lib/i18n/traducoes/en.json";

const idioma = vi.hoisted(() => ({ atual: "pt-BR" }));
vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (s: string) => (idioma.atual === "en" ? ((en as Record<string, string>)[s] ?? s) : s),
}));
// Without a query provider the agent selector does not render at all, and the
// probe would measure a row that is missing the control it is about.
vi.mock("@/hooks/inbox/useAssignableMembers", () => {
  const data = [{ user_id: "u-1", full_name: "Ana", email: "ana@example.com" }];
  return { useAssignableMembers: () => ({ data }) };
});
vi.mock("@/hooks/auth/AuthProvider", () => {
  const activeOrg = { orgId: "org-1", name: "Org", role: "manager", visibility_mode: "all" };
  return { useAuth: () => ({ activeOrg }) };
});
// O caso de PRODUÇÃO: dois números conectados (liga o seletor de número), o
// papel é de gestão (liga o de atendente) e a organização tem etiqueta. É nesse
// arranjo que a linha dos seletores quebrava em DUAS faixas no origin/main.
vi.mock("@/hooks/channels/useChannelSessions", () => {
  // Referência ESTÁVEL: array novo a cada render faria o efeito do seletor
  // re-disparar sem fim ("Too many re-renders").
  const data = [
    { id: "c1", display_name: "Comercial" },
    { id: "c2", display_name: "Suporte" },
  ];
  return { channelLabel: (c: { display_name: string }) => c.display_name, useChannelSessions: () => ({ data }) };
});
vi.mock("@/hooks/inbox/useConversationTags", () => {
  const data = ["vip", "suporte"];
  return { useConversationTagVocabulary: () => ({ data }) };
});
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => {
  // Referência estável também aqui: array novo a cada chamada alimenta o laço de
  // setState-durante-render do seletor de etiqueta ("Too many re-renders").
  const data: string[] = [];
  return { useContactTagVocabulary: () => ({ data }) };
});
// Contagens de 2 dígitos, como numa instalação viva: elas alargam as abas e
// são o caso medido na issue.
vi.mock("@/hooks/inbox/useConversationCounts", () => {
  const data = { fila: 47, automatico: 12, mine: 8, all: 130, closed: 25, archived: 9 };
  return { useConversationCounts: () => ({ data }) };
});

const VALUE: InboxFiltersValue = { tab: "ai", search: "", onlyUnread: false };
const FILAS = [{ id: "fila-1", name: "Plantão", color: "#2e7d32" }] as never;

/** A coluna da lista: `LIMITES_LISTA` (240–520) e o padrão da faixa `xl` (272). */
const COLUNAS = [240, 272, 300, 380];

function chromeBinario(): string {
  const candidatos = [process.env.CHROME_BIN, process.env.CHROMIUM_BIN].filter((x): x is string => !!x);
  for (const binario of candidatos) if (existsSync(binario)) return binario;
  // Playwright em seu cache padrão, na VPS.
  const cache = `${process.env.HOME ?? "/root"}/.cache/ms-playwright`;
  if (existsSync(cache)) {
    for (const versao of ["chromium-1255"]) {
      for (const pasta of ["chrome-linux64", "chrome-linux"]) {
        const caminho = `${cache}/${versao}/${pasta}/chrome`;
        if (existsSync(caminho)) return caminho;
      }
    }
  }
  throw new Error(
    "Sem Chromium. Instale um browser ou aponte CHROME_BIN — esta sonda NÃO pula: " +
      "medir layout sem browser seria o verde por ausência de motor que ela existe para evitar.",
  );
}

async function compilarCssDoProduto(): Promise<string> {
  const origem = "app/globals.css";
  const resultado = await postcss([tailwind()]).process(readFileSync(origem, "utf8"), { from: origem });
  return resultado.css;
}

/** A fonte real, em data URL — sem ela a largura do rótulo é a do fallback. */
function fonteRealEmBase64(): string {
  const woff2 = "app/fonts/atkinson-hyperlegible-400-latin-latin-ext.woff2";
  return `@font-face{font-family:"AtkinsonSonda";src:url(data:font/woff2;base64,${readFileSync(woff2).toString("base64")}) format("woff2");}`;
}

function montar() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <InboxFilters value={VALUE} onChange={() => {}} filas={FILAS} />
    </QueryClientProvider>,
  );
}

/** The phone drawer, open: that is where the selectors live below `md`. */
function htmlDaGaveta(): string {
  montar();
  fireEvent.click(screen.getByTestId("abrir-filtros"));
  return screen.getByTestId("gaveta-de-filtros").outerHTML;
}

/** Each selector against its box: whole label, whole arrow, inside `caixa`. */
const MEDIR_SELETORES = `(() => {
  const gaveta = document.querySelector('[data-testid="gaveta-de-filtros"]');
  const caixa = gaveta || document.getElementById("coluna");
  const filtros = gaveta || caixa.querySelector('[data-testid="fila-de-filtros"]');
  const limite = caixa.getBoundingClientRect();
  const seletores = Array.prototype.filter.call(
    filtros.querySelectorAll('[role=combobox], [aria-haspopup=menu]'),
    (el) => el.getBoundingClientRect().width > 0,
  );
  return {
    rolagem: Math.max(caixa.scrollWidth - caixa.clientWidth, document.documentElement.scrollWidth - innerWidth),
    seletores: seletores.map((el) => {
      const r = el.getBoundingClientRect();
      const rotulo = el.querySelector("span");
      const seta = el.querySelector("svg");
      const s = seta ? seta.getBoundingClientRect() : null;
      return {
        nome: el.textContent,
        largura: Math.round(r.width),
        dentro: r.left >= limite.left - 0.5 && r.right <= limite.right + 0.5,
        rotuloInteiro: !rotulo || rotulo.scrollWidth <= rotulo.clientWidth + 1,
        seta: el.getAttribute("role") !== "combobox" || (s.width >= 15 && s.right <= r.right && s.left >= r.left),
      };
    }),
  };
})()`;

type Medida = {
  rolagem: number;
  seletores: Array<{ nome: string; largura: number; dentro: boolean; rotuloInteiro: boolean; seta: boolean }>;
};

function htmlDoInboxFilters(): string {
  const { container } = montar();
  const raiz = container.firstElementChild;
  expect(raiz, "o InboxFilters não renderizou nada").toBeTruthy();
  return raiz!.outerHTML;
}

/**
 * O gate de armamento. `skipIf` deixa o CI ver "skipped" — que é a foto honesta
 * de "não medi": uma sonda desarmada não passa, ela some do placar.
 */
const ARMADA = process.env.SONDA_TOPO_INBOX === "1";

describe("sonda — o topo da lista do Inbox, medido em browser", () => {
  it.skipIf(!ARMADA)(
    "a busca fica larga e nenhum filtro rola nem fica cortado em toda a faixa de coluna",
    async () => {
      const css = await compilarCssDoProduto();
      const html = htmlDoInboxFilters();
      let browser: Browser | null = null;
      const linhas: Array<Record<string, unknown>> = [];
      try {
        browser = await chromium.launch({ executablePath: chromeBinario() });
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        await page.setContent(
          `<!doctype html><html><head><meta charset="utf-8"><style>${fonteRealEmBase64()}</style>` +
            `<style>:root{--font-atkinson:"AtkinsonSonda"}</style><style>${css}</style></head>` +
            `<body style="margin:0"><div id="coluna" style="width:272px">${html}</div></body></html>`,
        );
        for (const larguraDaColuna of COLUNAS) {
          await page.evaluate((w) => {
            document.getElementById("coluna")!.style.width = `${w}px`;
          }, larguraDaColuna);
          linhas.push(
            await page.evaluate(`(() => {
              const coluna = document.getElementById("coluna");
              const raiz = coluna.firstElementChild;
              const fila = coluna.querySelector('[data-testid="fila-de-filtros"]');
              const campo = coluna.querySelector('input[aria-label]');
              const retanguloDaFila = fila ? fila.getBoundingClientRect() : null;
              // "Linhas" da fila = tops distintos entre os filhos visíveis.
              const filhosDaFila = fila
                ? Array.prototype.filter.call(fila.children, (c) => c.getBoundingClientRect().width > 0)
                : [];
              const tops = new Set(filhosDaFila.map((c) => Math.round(c.getBoundingClientRect().top)));
              const retanguloDoCampo = campo ? campo.getBoundingClientRect() : null;
              const abas = coluna.querySelector('[role="tablist"]');
              const filhos = Array.prototype.map.call(raiz.children, (c) => ({
                h: Math.round(c.getBoundingClientRect().height),
                cls: String(c.className || "").slice(0, 60),
              }));
              return {
                abas_h: abas ? Math.round(abas.getBoundingClientRect().height) : 0,
                abas_w: abas ? Math.round(abas.getBoundingClientRect().width) : 0,
                filhos,
                coluna: Math.round(coluna.getBoundingClientRect().width),
                topo_h: Math.round(raiz.getBoundingClientRect().height),
                campo_w: retanguloDoCampo ? Math.round(retanguloDoCampo.width) : 0,
                fila_h: retanguloDaFila ? Math.round(retanguloDaFila.height) : 0,
                fila_linhas: retanguloDaFila ? tops.size : 0,
                fila_rolagem: fila ? fila.scrollWidth - fila.clientWidth : 0,
              };
            })()`),
          );
        }
      } finally {
        await browser?.close();
      }

      // `info`, e não `log`: o `no-console` do projeto só deixa warn/error/info.
      console.info("\n#6667 — topo do Inbox (browser real, fonte real, CSS do produto)");
      for (const r of linhas) {
        console.info(
          `coluna=${String(r.coluna).padStart(4)}px topo=${String(r.topo_h).padStart(3)}px ` +
            `campo=${String(r.campo_w).padStart(3)}px fila=${String(r.fila_h).padStart(2)}px ` +
            `linhas_da_fila=${r.fila_linhas} rolagem_da_fila=${r.fila_rolagem}px ` +
            `abas=${r.abas_h}px`,
          JSON.stringify(r.filhos),
        );
      }

      // Guarda de vacuidade: sem nada medido, tudo abaixo passaria por não haver o
      // que verificar.
      expect(linhas).toHaveLength(COLUNAS.length);
      for (const r of linhas) {
        // The row wraps; it never scrolls, because scrolling cut the last selector.
        expect(r.fila_h as number, "a fila de filtros não existe").toBeGreaterThanOrEqual(32);
        expect(r.fila_rolagem as number, "a fila de filtros voltou a rolar").toBe(0);
        // O campo de busca ganhou largura: antes, dividindo a linha com os
        // chips, sobravam ~92 px a 272.
        expect(r.campo_w as number, "o campo de busca sumiu ou não é flex-1").toBeGreaterThan(200);
      }
    },
  );

  it.skipIf(!ARMADA).each([
    ["en", 1440, "coluna"],
    ["en", 390, "gaveta"],
    ["pt-BR", 1440, "coluna"],
    ["pt-BR", 390, "gaveta"],
  ] as const)("%s a %i px: cada seletor inteiro, com a seta, sem deslocamento horizontal", async (lingua, largura, onde) => {
    idioma.atual = lingua;
    let html: string;
    try {
      html = onde === "gaveta" ? htmlDaGaveta() : `<div id="coluna" style="width:272px">${htmlDoInboxFilters()}</div>`;
    } finally {
      idioma.atual = "pt-BR";
      cleanup();
    }
    const css = await compilarCssDoProduto();
    const browser = await chromium.launch({ executablePath: chromeBinario() });
    try {
      const page = await browser.newPage({ viewport: { width: largura, height: 900 } });
      await page.setContent(
        `<!doctype html><html><head><meta charset="utf-8"><style>${fonteRealEmBase64()}</style>` +
          `<style>:root{--font-atkinson:"AtkinsonSonda"}</style><style>${css}</style></head>` +
          `<body style="margin:0">${html}</body></html>`,
      );
      const medida = (await page.evaluate(MEDIR_SELETORES)) as Medida;
      if (process.env.SONDA_FOTO) {
        await page.waitForTimeout(600);
        await page.screenshot({ path: `${process.env.SONDA_FOTO}/filtros-${lingua}-${largura}.png` });
      }
      console.info(lingua, largura, JSON.stringify(medida));
      expect(medida.seletores).toHaveLength(4);
      expect(medida.rolagem).toBeLessThanOrEqual(0);
      for (const s of medida.seletores) {
        expect(s, s.nome).toMatchObject({ dentro: true, rotuloInteiro: true, seta: true });
      }
    } finally {
      await browser.close();
    }
  });
});
