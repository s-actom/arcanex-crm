/**
 * ZONA DE PERIGO (Configurações › Organização) — o reset de dados de teste.
 *
 * Esta action é a única do produto que apaga dado de cliente em massa, e ela
 * usa o client de SERVICE ROLE, que bypassa RLS. Isso inverte quem protege o
 * vizinho: não é mais o Postgres, é o `.eq("organization_id", …)` de cada
 * DELETE. Um `.eq` esquecido não devolve erro, não fica vermelho em lugar
 * nenhum, e esvazia o banco INTEIRO — todas as organizações da instalação.
 *
 * Por isso o teste não pergunta "a action funciona?". Ele pergunta três coisas
 * que só falham em produção:
 *
 *   1. **Todo** DELETE carrega o filtro de organização, e o valor do filtro é
 *      o da SESSÃO — nunca o que veio no input. A varredura é sobre as
 *      chamadas realmente emitidas, não sobre uma lista escrita à mão: tabela
 *      nova acrescentada em `RAIZES_DO_APAGAMENTO` entra na conta sozinha.
 *   2. A ORDEM respeita as três FKs `ON DELETE RESTRICT` para `contacts`
 *      (`messages`, `conversations`, `calendar_appointments`). Errar a ordem
 *      não é estética: o Postgres devolve 23503 e o reset para no meio.
 *   3. Quem não é admin, e quem digitou o nome errado, não emite DELETE nenhum
 *      — e a conferência do nome é feita contra o `display_name` LIDO DO BANCO,
 *      porque uma server action é endpoint público e o diálogo do navegador
 *      não é gate de nada.
 *
 * O que este arquivo NÃO prova: que o filtro funciona no Postgres de verdade.
 * Isso é `tests/e2e/zona-de-perigo-apaga-dados-de-teste.spec.ts`, que apaga a
 * organização A pela TELA e confere no banco que a B ficou inteira.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RAIZES_DO_APAGAMENTO } from "@/lib/settings/apagar-dados-operacionais";

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
const USER = "11111111-1111-4111-8111-111111111111";
const NOME_DA_ORG = "Clínica Bem Viver";

interface Delecao {
  tabela: string;
  filtros: Record<string, unknown>;
}

const delecoes: Delecao[] = [];
const mudancas: Delecao[] = [];
/** A22: as contagens da prévia (`select(..., { head: true })`), com os filtros recebidos. */
const contagens: Delecao[] = [];
/** Quando setada, a contagem desta tabela devolve erro. */
let contagemQueFalha: string | null = null;
const auditadas: Array<Record<string, unknown>> = [];

let papel = "admin";
let ehPlatformAdmin = false;
let escopo: string | null = "full";
let mfaPendente = false;
let nomeNoBanco: string | null = NOME_DA_ORG;
/** Quando setado, o DELETE nesta tabela devolve erro — simula a parada no meio. */
let tabelaQueFalha: string | null = null;
/** Largest DELETE this table finishes before `statement timeout`, in rows. */
const linhasQueCabemNoPrazo: Record<string, number> = {};
/** Quantas linhas a tabela tem; cada DELETE apaga até ao limite que recebeu. */
const linhasPorTabela: Record<string, number> = {};
/** D10: arquivos "existentes" na pasta da organização no bucket `propostas`. */
let arquivosNoBucket: Array<{ name: string }> = [];
const removidosDoBucket: string[][] = [];
let listagemDoBucketFalha = false;

vi.mock("next/headers", () => ({
  headers: async () => new Map<string, string>([["x-request-id", "req-teste"]]),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (e: Record<string, unknown>) => {
    auditadas.push(e);
  }),
}));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({ id: USER, is_platform_admin: ehPlatformAdmin, platform_admin_scope: ehPlatformAdmin ? escopo : null })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: ORG, name: NOME_DA_ORG, role: papel })),
  mfaEmDivida: vi.fn(async () => mfaPendente),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteFalso() }));

/**
 * Dublê no formato do PostgREST. `delete()` e `select()` são thenables que
 * acumulam os `.eq()` recebidos — é essa acumulação, e não uma inspeção do
 * código-fonte, que responde "o filtro estava lá?".
 */
function clienteFalso() {
  return {
    from(tabela: string) {
      const filtros: Record<string, unknown> = {};
      const construtor = {
        not: () => construtor,
        or: () => construtor,
        eq(coluna: string, valor: unknown) {
          filtros[coluna] = valor;
          return construtor;
        },
        /** The steps before the roots: store notices and history cursors. */
        update(_muda: unknown) {
          const passo = {
            not: () => passo,
            in: () => passo,
            eq(coluna: string, valor: unknown) {
              filtros[coluna] = valor;
              return passo;
            },
            then(resolve: (r: unknown) => void) {
              mudancas.push({ tabela, filtros: { ...filtros } });
              resolve({ error: null });
            },
          };
          return passo;
        },
        delete(_opcoes?: { count?: string }) {
          let ate = Infinity;
          const alvo = {
            not: () => alvo,
            or: () => alvo,
            eq(coluna: string, valor: unknown) {
              filtros[coluna] = valor;
              return alvo;
            },
            /** The bound is the position the fake handed out: rows are numbered from 1. */
            lte(coluna: string, valor: unknown) {
              expect(coluna).toBe("id");
              ate = Number(valor);
              return alvo;
            },
            then(resolve: (r: unknown) => void) {
              delecoes.push({ tabela, filtros: { ...filtros } });
              if (tabelaQueFalha === tabela) {
                resolve({ count: null, error: { code: "23503", message: `falhou em ${tabela}` } });
                return;
              }
              const apagadas = Math.min(ate, linhasPorTabela[tabela] ?? 0);
              if (apagadas > (linhasQueCabemNoPrazo[tabela] ?? Infinity)) {
                resolve({ count: null, error: { code: "57014", message: "canceling statement due to statement timeout" } });
                return;
              }
              if (linhasPorTabela[tabela]) linhasPorTabela[tabela] -= apagadas;
              resolve({ count: apagadas, error: null });
            },
          };
          return alvo;
        },
        select(_colunas: string, opcoes?: { count?: string; head?: boolean }) {
          if (opcoes?.head) {
            const contador = {
              not: () => contador,
              or: () => contador,
              eq(coluna: string, valor: unknown) {
                filtros[coluna] = valor;
                return contador;
              },
              then(resolve: (r: unknown) => void) {
                contagens.push({ tabela, filtros: { ...filtros } });
                if (contagemQueFalha === tabela) {
                  resolve({ count: null, error: { message: `contagem falhou em ${tabela}` } });
                  return;
                }
                resolve({ count: linhasPorTabela[tabela] ?? 0, error: null });
              },
            };
            return contador;
          }
          return construtor;
        },
        order(coluna: string) {
          expect(coluna).toBe("id");
          return construtor;
        },
        range(de: number, ate: number) {
          expect(ate).toBe(de);
          expect(filtros.organization_id).toBe(ORG);
          return {
            maybeSingle: async () => ({ data: de < (linhasPorTabela[tabela] ?? 0) ? { id: de + 1 } : null, error: null }),
          };
        },
        async maybeSingle() {
          if (tabela !== "organizations") return { data: null, error: null };
          if (filtros.id !== ORG) return { data: null, error: null };
          return {
            data: nomeNoBanco === null ? null : { display_name: nomeNoBanco },
            error: null,
          };
        },
      };
      return construtor;
    },
    storage: {
      from(bucket: string) {
        if (bucket !== "propostas") throw new Error(`bucket inesperado: ${bucket}`);
        return {
          // O `storage-js` real devolve a PRIMEIRA página quando não recebe
          // offset — e o código de produção não manda offset, de propósito
          // (comentário em `lib/settings/apagar-dados-operacionais.ts`): cada
          // `remove()` já tira do bucket o que foi listado, então a chamada
          // seguinte devolve o lote seguinte na mesma posição. Este dublê
          // reproduz isso, e o `limit` porque sem ele o laço de paginação
          // passaria por inteiro contra um dublê que devolve tudo de uma vez.
          async list(pasta: string, options?: { limit?: number }) {
            if (listagemDoBucketFalha) return { data: null, error: { message: "falhou" } };
            // A pasta pedida TEM de ser a da própria organização — um teste
            // chamado "apaga só a própria org" que não confere isso deixaria
            // passar `list("")` (a raiz, de todas as organizações) sem acusar.
            if (pasta !== ORG) return { data: [], error: null };
            const limite = options?.limit ?? 100;
            return { data: arquivosNoBucket.slice(0, limite), error: null };
          },
          async remove(caminhos: string[]) {
            removidosDoBucket.push(caminhos);
            // Simula a remoção de verdade: a listagem seguinte não pode
            // devolver o mesmo arquivo de novo (senão o laço de paginação do
            // código real vira loop infinito contra este dublê).
            const nomes = new Set(caminhos.map((c) => c.split("/").pop()));
            arquivosNoBucket = arquivosNoBucket.filter((a) => !nomes.has(a.name));
            return { data: null, error: null };
          },
        };
      },
    },
  };
}

import { apagarDadosOperacionaisDaOrganizacao } from "@/app/actions/settings/apagarDadosOperacionaisDaOrganizacao";
import { contarDadosParaLimparDaOrganizacao } from "@/app/actions/settings/contarDadosParaLimparDaOrganizacao";

beforeEach(() => {
  mudancas.length = 0;
  delecoes.length = 0;
  contagens.length = 0;
  contagemQueFalha = null;
  auditadas.length = 0;
  papel = "admin";
  ehPlatformAdmin = false;
  escopo = "full";
  mfaPendente = false;
  nomeNoBanco = NOME_DA_ORG;
  tabelaQueFalha = null;
  for (const k of Object.keys(linhasPorTabela)) delete linhasPorTabela[k];
  for (const k of Object.keys(linhasQueCabemNoPrazo)) delete linhasQueCabemNoPrazo[k];
  arquivosNoBucket = [];
  removidosDoBucket.length = 0;
  listagemDoBucketFalha = false;
});

describe("zona de perigo: o apagamento não sai da própria organização", () => {
  it("todo DELETE emitido carrega organization_id = o da SESSÃO", async () => {
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });

    expect(r.ok).toBe(true);
    // Sanidade da sonda: um `expect` sobre uma lista vazia passaria calado.
    // The roots, plus the delivery receipts of the hotel module.
    expect(delecoes.length).toBe(RAIZES_DO_APAGAMENTO.length + 1);
    expect(delecoes.length).toBeGreaterThan(0);

    const semFiltro = delecoes.filter((d) => d.filtros.organization_id !== ORG);
    expect(semFiltro.map((d) => d.tabela)).toEqual([]);
    expect(mudancas.map((m) => [m.tabela, m.filtros.organization_id])).toEqual([
      ["webhook_events_log", ORG],
      ["hotelaria_reservas", ORG],
      ["hotelaria_propriedades", ORG],
    ]);
  });

  it("nenhum DELETE usa outra organização, nem mesmo por engano de variável", async () => {
    await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    for (const d of delecoes) {
      expect(d.filtros.organization_id).not.toBe(OUTRA_ORG);
      expect(d.filtros.organization_id).toBeTruthy();
    }
  });

  it("apaga exatamente as dezenove raízes declaradas — nem tabela a mais, nem a menos", async () => {
    await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    expect(delecoes.map((d) => d.tabela)).toEqual([
      "messages",
      "conversations",
      "calendar_appointments",
      "orders",
      "crm_proposals",
      "crm_tasks",
      "vendas_registradas",
      "pagamento_recebimentos",
      "webhook_lead_captures",
      "voice_calls",
      "crm_leads",
      "contacts",
      // A22 (#4887): o módulo Empresas e pessoas entra no reset.
      "import_batches",
      "people",
      "companies",
      // Copies of names and phones.
      "agent_inbox_items",
      "idempotency_keys",
      "outbound_copies",
      "event_log",
      "hotelaria_recebimentos",
    ]);
  });

  it("contacts sai por último: as três FKs RESTRICT vêm antes dele", async () => {
    await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    const ordem = delecoes.map((d) => d.tabela);
    const posContacts = ordem.indexOf("contacts");
    expect(posContacts).toBeGreaterThan(-1);
    for (const restrita of ["messages", "conversations", "calendar_appointments"]) {
      expect(ordem.indexOf(restrita)).toBeGreaterThan(-1);
      expect(ordem.indexOf(restrita)).toBeLessThan(posContacts);
    }
  });

  it("a prospecção fica de fora: a tomba de opt-out (suppression_salt) não pode cair por cascata", async () => {
    await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    const apagadas = new Set(delecoes.map((d) => d.tabela));
    expect(apagadas.has("prospecting_campaigns")).toBe(false);
    expect(apagadas.has("prospecting_candidates")).toBe(false);
  });

  it("nenhuma tabela que a feature promete PRESERVAR aparece no apagamento", async () => {
    await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    const apagadas = new Set(delecoes.map((d) => d.tabela));
    for (const preservada of [
      "organizations",
      "user_organizations",
      "crm_pipelines",
      "crm_stages",
      "ai_agents",
      "ai_provider_credentials",
      "channel_sessions",
      "api_tokens",
      "api_audit_log",
      "lgpd_requests",
    ]) {
      expect(apagadas.has(preservada)).toBe(false);
    }
  });
});

describe("zona de perigo: quem pode puxar o gatilho", () => {
  for (const papelSemPoder of ["agent", "viewer", "manager"]) {
    it(`${papelSemPoder} recebe forbidden_role e não emite DELETE nenhum`, async () => {
      papel = papelSemPoder;
      const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
      expect(r).toEqual({ ok: false, error: "forbidden_role" });
      expect(delecoes).toEqual([]);
      expect(auditadas).toEqual([]);
    });
  }

  it("sessão com fator de MFA pendente não apaga nada", async () => {
    mfaPendente = true;
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    expect(r).toEqual({ ok: false, error: "mfa_required" });
    expect(delecoes).toEqual([]);
  });

  it("platform admin passa mesmo sem papel de admin no tenant", async () => {
    papel = "viewer";
    ehPlatformAdmin = true;
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    expect(r.ok).toBe(true);
    expect(delecoes.length).toBe(RAIZES_DO_APAGAMENTO.length + 1);
  });

  it("platform admin SÓ LEITURA que é viewer na empresa não apaga nada", async () => {
    // O acompanhamento já é barrado por `supportWriteError`; este é o outro
    // caminho: o support_readonly que também é membro comum da empresa. O
    // atalho de papel exige scope full (`escreveComoPlatformAdmin`).
    papel = "viewer";
    ehPlatformAdmin = true;
    escopo = "support_readonly";
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    expect(r).toEqual({ ok: false, error: "forbidden_role" });
    expect(delecoes).toEqual([]);
    expect(auditadas).toEqual([]);
  });
});

describe("zona de perigo: a confirmação é conferida no SERVIDOR", () => {
  it("nome errado não apaga nada, mesmo com papel de admin", async () => {
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: "Clinica Bem Viver" });
    expect(r).toEqual({ ok: false, error: "confirmacao_nao_confere" });
    expect(delecoes).toEqual([]);
  });

  it("string vazia é recusada antes de tocar no banco", async () => {
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: "   " });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("confirmacao_nao_confere");
    expect(delecoes).toEqual([]);
  });

  it("o nome conferido é o do BANCO — trocá-lo lá derruba a confirmação antiga", async () => {
    nomeNoBanco = "Outro Nome Ltda";
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    expect(r).toEqual({ ok: false, error: "confirmacao_nao_confere" });
    expect(delecoes).toEqual([]);

    const certo = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: "Outro Nome Ltda" });
    expect(certo.ok).toBe(true);
  });
});

describe("zona de perigo: o apagamento deixa rastro", () => {
  it("time runs out half way: the screen is told it is partial, and clicking again finishes", async () => {
    linhasPorTabela.messages = 7;
    linhasPorTabela.event_log = 3;
    let agora = 0;
    // Every look at the clock costs 10 s, so the 45 s budget ends a few tables in.
    const relogio = vi.spyOn(Date, "now").mockImplementation(() => (agora += 10_000));
    const primeira = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    relogio.mockRestore();

    expect(primeira).toMatchObject({ ok: false, error: "apagamento_parcial" });
    expect(linhasPorTabela.event_log).toBe(3);

    const segunda = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    expect(segunda.ok).toBe(true);
    if (segunda.ok) expect(segunda.counts).toMatchObject({ messages: 0, event_log: 3 });
  });

  it("audita org.dados_operacionais_apagados com as contagens", async () => {
    linhasPorTabela.messages = 12;
    linhasPorTabela.contacts = 3;
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.counts).toMatchObject({ messages: 12, contacts: 3 });
    expect(auditadas.length).toBe(1);
    expect(auditadas[0]).toMatchObject({
      action: "org.dados_operacionais_apagados",
      organizationId: ORG,
      actorUserId: USER,
      bypassedRls: true,
    });
    expect((auditadas[0]!.metadata as { counts: Record<string, number> }).counts.messages).toBe(12);
  });

  it("parada no meio audita o que JÁ foi apagado — não some com a contagem parcial", async () => {
    linhasPorTabela.messages = 7;
    linhasPorTabela.conversations = 2;
    tabelaQueFalha = "crm_leads";

    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });

    expect(r.ok).toBe(false);
    // Seven messages are gone for good: "could not delete" would be false.
    if (!r.ok) expect(r.error).toBe("apagamento_parcial");
    // `contacts` vem depois de `crm_leads`: a parada precisa ser antes dele,
    // senão o teste não estaria exercitando parada nenhuma.
    expect(delecoes.map((d) => d.tabela)).not.toContain("contacts");
    expect(auditadas.length).toBe(1);
    const meta = auditadas[0]!.metadata as { counts: Record<string, number>; falhou_em?: string };
    expect(meta.counts.messages).toBe(7);
    expect(meta.falhou_em).toBe("crm_leads");
  });

  it("a stop before anything was deleted says so, and is not called partial", async () => {
    tabelaQueFalha = "messages";
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    expect(r).toMatchObject({ ok: false, error: "db_error" });
  });
});

describe("wiping an account of any size", () => {
  it("deletes in batches, every one with the session's organization", async () => {
    linhasPorTabela.contacts = 10_000;
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });

    expect(r.ok && r.counts.contacts).toBe(10_000);
    const deContactos = delecoes.filter((d) => d.tabela === "contacts");
    expect(deContactos.length).toBeGreaterThan(1);
    expect(deContactos.every((d) => d.filtros.organization_id === ORG)).toBe(true);
  });

  it("a batch the database cancels is tried again smaller, until it fits", async () => {
    linhasPorTabela.contacts = 3_000;
    linhasQueCabemNoPrazo.contacts = 90;
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    expect(r.ok && r.counts.contacts).toBe(3_000);
  });

  it("a row that never fits stops the wipe, out loud, with what already went", async () => {
    linhasPorTabela.messages = 5;
    linhasPorTabela.contacts = 3;
    linhasQueCabemNoPrazo.contacts = 0;
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    expect(r).toMatchObject({ ok: false, error: "apagamento_parcial" });
    expect(auditadas[0]!.metadata).toMatchObject({ falhou_em: "contacts", counts: { messages: 5, contacts: 0 } });
  });

  it("a contact something else still holds stops the wipe, instead of trying for ever", async () => {
    tabelaQueFalha = "contacts";
    linhasPorTabela.messages = 4;
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
    expect(r).toMatchObject({ ok: false, error: "apagamento_parcial" });
    expect(delecoes.filter((d) => d.tabela === "contacts")).toHaveLength(1);
    expect(auditadas[0]!.metadata).toMatchObject({ falhou_em: "contacts", counts: { messages: 4 } });
  });

  it("stops before the proxy cuts the request, and says it is not finished", async () => {
    linhasPorTabela.messages = 100_000;
    let agora = 1_000_000;
    const relogio = vi.spyOn(Date, "now").mockImplementation(() => (agora += 10_000));
    try {
      const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });
      expect(r).toMatchObject({ ok: false, error: "apagamento_parcial" });
    } finally {
      relogio.mockRestore();
    }
    expect(linhasPorTabela.messages).toBeGreaterThan(0);
  });
});

describe("zona de perigo: D10 — os PDFs de proposta somem junto (bucket `propostas`)", () => {
  it("limpa a pasta da organização no bucket e audita a contagem", async () => {
    arquivosNoBucket = [{ name: "p1.pdf" }, { name: "p2.pdf" }];
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });

    expect(r.ok).toBe(true);
    expect(removidosDoBucket).toEqual([[`${ORG}/p1.pdf`, `${ORG}/p2.pdf`]]);
    const meta = auditadas[0]!.metadata as { pdfs_removidos: number };
    expect(meta.pdfs_removidos).toBe(2);
  });

  it("mais de 100 arquivos: pagina a listagem e remove TODOS (I7)", async () => {
    arquivosNoBucket = Array.from({ length: 137 }, (_, i) => ({ name: `p${i}.pdf` }));
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });

    expect(r.ok).toBe(true);
    const totalRemovido = removidosDoBucket.flat().length;
    expect(totalRemovido).toBe(137);
    const meta = auditadas[0]!.metadata as { pdfs_removidos: number };
    expect(meta.pdfs_removidos).toBe(137);
  });

  it("pasta vazia: nao chama remove, pdfs_removidos = 0", async () => {
    arquivosNoBucket = [];
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });

    expect(r.ok).toBe(true);
    expect(removidosDoBucket).toEqual([]);
    const meta = auditadas[0]!.metadata as { pdfs_removidos: number };
    expect(meta.pdfs_removidos).toBe(0);
  });

  it("listagem do bucket falha: o reset dos dados nao falha por causa disso", async () => {
    arquivosNoBucket = [{ name: "p1.pdf" }];
    listagemDoBucketFalha = true;
    const r = await apagarDadosOperacionaisDaOrganizacao({ confirmNome: NOME_DA_ORG });

    expect(r.ok).toBe(true);
    expect(removidosDoBucket).toEqual([]);
    // The rows are gone and the PDFs are not: the screen has to say it.
    expect(r).toMatchObject({ pdfsPorRemover: true });
    expect(auditadas[0]!.metadata).toMatchObject({ pdfs_por_remover: true });
  });
});

describe("limpar dados de teste: a PRÉVIA (A22)", () => {
  it("conta uma vez cada raiz, na mesma ordem do apagamento, só da organização da SESSÃO, sem apagar nada", async () => {
    linhasPorTabela.people = 4;
    linhasPorTabela.companies = 2;

    const r = await contarDadosParaLimparDaOrganizacao();

    expect(r.ok).toBe(true);
    // A lista é a MESMA do apagamento: tabela nova nas raízes entra na prévia sozinha.
    expect(contagens.map((c) => c.tabela)).toEqual(RAIZES_DO_APAGAMENTO.map((r) => r.tabela));
    expect(contagens.every((c) => c.filtros.organization_id === ORG)).toBe(true);
    expect(delecoes).toEqual([]);
    if (r.ok) {
      expect(r.counts.people).toBe(4);
      expect(r.counts.companies).toBe(2);
      expect(r.counts.contacts).toBe(0);
    }
  });

  it("falha de contagem NÃO vira zero: devolve db_error", async () => {
    contagemQueFalha = "people";
    const r = await contarDadosParaLimparDaOrganizacao();
    expect(r).toEqual({ ok: false, error: "db_error" });
  });

  for (const papelSemPoder of ["agent", "viewer", "manager"]) {
    it(`${papelSemPoder} recebe forbidden_role e não conta nada`, async () => {
      papel = papelSemPoder;
      const r = await contarDadosParaLimparDaOrganizacao();
      expect(r).toEqual({ ok: false, error: "forbidden_role" });
      expect(contagens).toEqual([]);
    });
  }
});
