import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RECURSOS_DO_CRON, esquecerRetrato, semearRetrato, type RecursoDoCron } from "@/lib/cron/piso-ocioso";

const h = vi.hoisted(() => ({
  admin: vi.fn(),
  autoriza: vi.fn(() => true),
  audit: vi.fn(),
  emitLeadActivity: vi.fn(),
  agendaRetornoNoCrm: vi.fn(),
  gravarValor: vi.fn(),
}));
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: h.emitLeadActivity }));
vi.mock("@/lib/followup/retorno-crm", () => ({ agendaRetornoNoCrm: h.agendaRetornoNoCrm }));
vi.mock("@/lib/propostas/valor-do-negocio", () => ({ gravarValorDaPropostaNoNegocio: h.gravarValor }));
vi.mock("@/lib/propostas/padroes-da-organizacao", () => ({
  buscarPadroesDaOrganizacao: async () => ({ followupDias: 3 }),
}));
vi.mock("@/lib/propostas/aviso-de-revisao", () => ({ resolverAvisoDeRevisaoSeProntaOuEncerrada: async () => {} }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.admin }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: h.autoriza }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
// O aviso nasce no idioma da organização; o dicionário fica de fora deste teste.
vi.mock("@/lib/i18n/idioma-do-aviso", () => ({
  idiomaDoAviso: async () => "pt-BR",
  preencher: (texto: string) => texto,
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { fecharEnvioDaProposta } from "@/lib/propostas/fecho-do-envio";

import { GET, recuperarPropostasTravadas } from "./route";

interface LinhaFalsa {
  id: string;
  organization_id: string;
  status: string;
  message_id?: string | null;
}

/**
 * Banco falso mínimo, mas que HONRA os filtros de verdade: o SELECT só
 * devolve linhas com `status = 'enviando'` (a sonda), e o UPDATE só toca
 * linha cujo status AINDA seja `enviando` no momento da escrita (a trava
 * atômica) — nunca as que a sonda listou. É essa diferença que prova o claim:
 * ignorar o `.eq("status","enviando")` do UPDATE faria o teste de corrida
 * (abaixo) reverter uma proposta que já tinha confirmado.
 *
 * `apósSelecionar` roda DEPOIS que a sonda já capturou seu retrato (mas antes
 * do UPDATE) — é o gancho que simula o ack chegando NO MEIO da rodada do cron.
 */
function bancoFalso(linhas: LinhaFalsa[], apósSelecionar?: () => void, mensagens: Record<string, string> = {}, falharLote?: number, donoDaMensagem: Record<string, string> = {}) {
  const avisos: Array<{ organization_id: string; ref_id: string }> = [];
  const tamanhosMensagens: number[] = [];
  const tamanhosAtualizacao: number[] = [];
  /** `organization_id` asked by each message read and proposal write; `undefined` = none. */
  const escopoDasLeituras: Array<string | undefined> = [];
  const escopoDasEscritas: Array<string | undefined> = [];
  const admin = {
    from: (tabela: string) => {
      if (tabela === "messages") {
        return {
          select: () => {
            let org: string | undefined;
            const consulta = {
              eq: (coluna: string, valor: string) => { if (coluna === "organization_id") org = valor; return consulta; },
              in: (_c: string, ids: string[]) => ({
                then: (resolve: (v: unknown) => void) => {
                  tamanhosMensagens.push(ids.length);
                  escopoDasLeituras.push(org);
                  resolve({
                    data: ids
                      .filter((id) => id in mensagens && (!org || (donoDaMensagem[id] ?? org) === org))
                      .map((id) => ({ id, status: mensagens[id], sent_via: "ai", metadata: { queued_reason: "channel_not_configured" } })),
                    error: null,
                  });
                },
              }),
            };
            return consulta;
          },
        };
      }
      if (tabela === "crm_proposals") {
        return {
          select: () => {
            let cursor: string | null = null;
            const consulta = {
              eq: () => consulta,
              lt: () => consulta,
              order: () => consulta,
              gt: (_coluna: string, id: string) => { cursor = id; return consulta; },
              limit: async (max: number) => {
                const retrato = linhas
                  .filter((l) => l.status === "enviando" && (cursor === null || l.id > cursor))
                  .sort((a, b) => a.id.localeCompare(b.id))
                  .slice(0, max)
                  .map((l) => ({ id: l.id, organization_id: l.organization_id, message_id: l.message_id ?? null }));
                apósSelecionar?.();
                return { data: retrato, error: null };
              },
            };
            return consulta;
          },
          update: (_dados: unknown) => {
            let ids: string[] = [];
            const filtros: Record<string, string> = {};
            const consulta = {
              in: (_c: string, lista: string[]) => { ids = lista; return consulta; },
              eq: (campo: string, valor: string) => { filtros[campo] = valor; return consulta; },
              select: async () => {
                if (filtros.status !== "enviando") throw new Error("UPDATE sem a trava .eq('status','enviando')");
                escopoDasEscritas.push(filtros.organization_id);
                tamanhosAtualizacao.push(ids.length);
                if (tamanhosAtualizacao.length === falharLote) return { data: null, error: { message: "write failed" } };
                const alvo = linhas.filter(
                  (l) => ids.includes(l.id) && l.status === "enviando" &&
                    (!filtros.organization_id || l.organization_id === filtros.organization_id),
                );
                for (const l of alvo) l.status = "rascunho";
                return { data: alvo.map((l) => ({ id: l.id })), error: null };
              },
            };
            return consulta;
          },
        };
      }
      if (tabela === "agent_inbox_items") {
        return { insert: async (linha: { organization_id: string; ref_id: string }) => { avisos.push(linha); return { error: null }; } };
      }
      throw new Error(`tabela inesperada: ${tabela}`);
    },
  };
  return { admin: admin as never, avisos, linhas, tamanhosMensagens, tamanhosAtualizacao, escopoDasLeituras, escopoDasEscritas };
}

describe("recuperarPropostasTravadas", () => {
  it("volta a rascunho proposta presa em enviando ha mais de 5 minutos, sem reenviar nada", async () => {
    const { admin } = bancoFalso([{ id: "prop-1", organization_id: "org-1", status: "enviando" }]);
    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1", async () => true);
    expect(result).toEqual({ scanned: 1, revertidas: 1, organizations: 1 });
  });

  it("reads messages and returns proposals to draft only inside the proposal's organization", async () => {
    const linhas: LinhaFalsa[] = [
      // Points at a message of another organization: it must not be read as this proposal's.
      { id: "prop-1", organization_id: "org-1", status: "enviando", message_id: "msg-alheia" },
      { id: "prop-2", organization_id: "org-2", status: "enviando" },
    ];
    const { admin, escopoDasLeituras, escopoDasEscritas } = bancoFalso(
      linhas, undefined, { "msg-alheia": "queued" }, undefined, { "msg-alheia": "org-2" },
    );

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1", async () => true);

    expect(escopoDasLeituras.length).toBeGreaterThan(0);
    expect(escopoDasLeituras).not.toContain(undefined);
    expect(escopoDasEscritas.sort()).toEqual(["org-1", "org-2"]);
    expect(result).toEqual({ scanned: 2, revertidas: 2, organizations: 2 });
  });

  it("nao mexe em nada quando nao ha proposta presa", async () => {
    const { admin } = bancoFalso([]);
    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1", async () => true);
    expect(result).toEqual({ scanned: 0, revertidas: 0, organizations: 0 });
  });

  it("agrupa por organizacao: duas propostas da mesma org geram UM aviso, nao dois", async () => {
    const { admin, avisos } = bancoFalso([
      { id: "prop-1", organization_id: "org-1", status: "enviando" },
      { id: "prop-2", organization_id: "org-1", status: "enviando" },
    ]);
    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1", async () => true);
    expect(result).toEqual({ scanned: 2, revertidas: 2, organizations: 1 });
    expect(avisos.length).toBe(1);
  });

  it("corrida: a mensagem confirmou entre o SELECT e o UPDATE — a trava .eq('status','enviando') protege, não reverte", async () => {
    const linhas: LinhaFalsa[] = [{ id: "prop-1", organization_id: "org-1", status: "enviando" }];
    const { admin, avisos } = bancoFalso(linhas, () => {
      linhas[0]!.status = "enviada"; // o ack chega ENTRE o SELECT e o UPDATE.
    });

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1", async () => true);
    expect(result).toEqual({ scanned: 1, revertidas: 0, organizations: 0 });
    expect(avisos.length).toBe(0);
    expect(linhas[0]!.status).toBe("enviada"); // continua enviada — não foi revertida.
  });

  it("mensagem ainda 'queued' (sem credencial, o agent-engine reagenda): nao reverte, nao e' presa de verdade (I1)", async () => {
    const linhas: LinhaFalsa[] = [{ id: "prop-1", organization_id: "org-1", status: "enviando", message_id: "msg-1" }];
    const { admin, avisos } = bancoFalso(linhas, undefined, { "msg-1": "queued" });

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1", async () => true);
    expect(result).toEqual({ scanned: 1, revertidas: 0, organizations: 0 });
    expect(avisos.length).toBe(0);
    expect(linhas[0]!.status).toBe("enviando"); // continua tentando — não é presa de verdade.
  });

  it("mensagem 'failed' de verdade: reverte normalmente", async () => {
    const linhas: LinhaFalsa[] = [{ id: "prop-1", organization_id: "org-1", status: "enviando", message_id: "msg-1" }];
    const { admin, avisos } = bancoFalso(linhas, undefined, { "msg-1": "failed" });

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1", async () => true);
    expect(result).toEqual({ scanned: 1, revertidas: 1, organizations: 1 });
    expect(avisos.length).toBe(1);
    expect(linhas[0]!.status).toBe("rascunho");
  });

  it("reaches a stuck proposal behind a full batch of still-queued messages", async () => {
    const linhas: LinhaFalsa[] = Array.from({ length: 500 }, (_, i) => ({
      id: `a-${String(i).padStart(3, "0")}`, organization_id: "org-1", status: "enviando", message_id: `msg-${i}`,
    }));
    const mensagens = Object.fromEntries(linhas.map((l) => [l.message_id!, "queued"]));
    linhas.push({ id: "z-stuck", organization_id: "org-1", status: "enviando" });
    const { admin, avisos, tamanhosMensagens } = bancoFalso(linhas, undefined, mensagens);

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1", async () => true);
    expect(result).toEqual({ scanned: 501, revertidas: 1, organizations: 1 });
    expect(linhas[500]!.status).toBe("rascunho");
    expect(linhas.slice(0, 500).every((l) => l.status === "enviando")).toBe(true);
    expect(Math.max(...tamanhosMensagens)).toBeLessThanOrEqual(100);
    expect(avisos).toHaveLength(1);
  });

  it("does not let a disabled organization consume the other organization's recovery budget", async () => {
    const linhas: LinhaFalsa[] = Array.from({ length: 500 }, (_, i) => ({
      id: `a-${String(i).padStart(3, "0")}`, organization_id: "org-disabled", status: "enviando",
    }));
    linhas.push({ id: "z-stuck", organization_id: "org-enabled", status: "enviando" });
    const { admin, avisos } = bancoFalso(linhas);
    const permitida = vi.fn(async (org: string) => org === "org-enabled");

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1", permitida);
    expect(result).toEqual({ scanned: 501, revertidas: 1, organizations: 1 });
    expect(linhas[500]!.status).toBe("rascunho");
    expect(permitida).toHaveBeenCalledTimes(2);
    expect(avisos.map((a) => a.organization_id)).toEqual(["org-enabled"]);
  });

  it("caps recoveries per sweep and bounds writes while issuing one notice per organization", async () => {
    const linhas: LinhaFalsa[] = Array.from({ length: 501 }, (_, i) => ({
      id: `a-${String(i).padStart(3, "0")}`, organization_id: "org-1", status: "enviando",
    }));
    const { admin, avisos, tamanhosAtualizacao } = bancoFalso(linhas);
    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1", async () => true);
    expect(result).toEqual({ scanned: 500, revertidas: 500, organizations: 1 });
    expect(linhas[500]!.status).toBe("enviando");
    expect(tamanhosAtualizacao).toEqual([100, 100, 100, 100, 100]);
    expect(avisos).toHaveLength(1);
  });

  it("counts only successful writes and links the notice to an actually recovered proposal", async () => {
    const linhas: LinhaFalsa[] = Array.from({ length: 101 }, (_, i) => ({
      id: `a-${String(i).padStart(3, "0")}`, organization_id: "org-1", status: "enviando",
    }));
    const { admin, avisos } = bancoFalso(linhas, undefined, {}, 1);
    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1", async () => true);
    expect(result).toEqual({ scanned: 101, revertidas: 1, organizations: 1 });
    expect(linhas.slice(0, 100).every((l) => l.status === "enviando")).toBe(true);
    expect(avisos[0]).toMatchObject({ ref_id: "a-100" });
    expect(linhas[100]!.status).toBe("rascunho");
  });

  it("a later page that cannot be read ends the sweep: what was selected is still returned and notified", async () => {
    const linhas: LinhaFalsa[] = Array.from({ length: 101 }, (_, i) => ({
      id: `a-${String(i).padStart(3, "0")}`, organization_id: "org-1", status: "enviando",
    }));
    const { admin, avisos } = bancoFalso(linhas);
    const original = (admin as unknown as { from: (t: string) => { select: () => { limit: (n: number) => Promise<unknown> } } }).from;
    let paginas = 0;
    (admin as unknown as { from: unknown }).from = (tabela: string) => {
      const q = original(tabela);
      if (tabela !== "crm_proposals") return q;
      return {
        ...q,
        select: () => {
          const consulta = q.select();
          const limit = consulta.limit;
          consulta.limit = async (n: number) => (++paginas === 2 ? { data: null, error: { message: "read failed" } } : limit(n));
          return consulta;
        },
      };
    };

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1", async () => true);
    expect(result).toEqual({ scanned: 100, revertidas: 100, organizations: 1 });
    expect(linhas[100]!.status).toBe("enviando");
    expect(avisos).toHaveLength(1);
  });

  it("sem message_id (processo morreu antes de enviar): reverte normalmente", async () => {
    const linhas: LinhaFalsa[] = [{ id: "prop-1", organization_id: "org-1", status: "enviando", message_id: null }];
    const { admin } = bancoFalso(linhas);

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1", async () => true);
    expect(result).toEqual({ scanned: 1, revertidas: 1, organizations: 1 });
  });
});

// ---------------------------------------------------------------------------
// A RODADA INTEIRA, com um admin de mentira (#4871).
//
// `proposta-travada` lê as propostas presas de TODAS as empresas num `select`
// só. A camada por empresa só vale se a rodada pular UMA empresa e processar a
// VIZINHA no mesmo passo — é o que os casos abaixo medem. A permissão entra por
// `permitida`, que é `moduloLigado(admin, "propostas", org)` na rota.
// ---------------------------------------------------------------------------

interface PresaNaCena {
  id: string;
  organization_id: string;
  message_id: string | null;
}

interface Cena {
  presas?: PresaNaCena[];
  instalacaoLigada?: boolean;
  linhas?: Array<{ organization_id: string; modulo: string; estado: string }>;
  erroLinhas?: string;
}

function adminDaRodada(cena: Cena) {
  const lidas: string[] = [];
  const revertidas: string[] = [];
  const avisos: Array<{ organization_id: string }> = [];
  /** O status de cada proposta viva: o UPDATE só toca quem ainda está `enviando`. */
  const estado = new Map((cena.presas ?? []).map((p) => [p.id, "enviando"]));

  function consulta(tabela: string) {
    lidas.push(tabela);
    const filtros: Record<string, unknown> = {};
    let escrita: Record<string, unknown> | null = null;
    let cursor: string | null = null;
    let limite = Infinity;

    const resolver = (): { data: unknown; error: unknown } => {
      if (tabela === "platform_config") {
        return {
          data: cena.instalacaoLigada ? [{ chave: "MODULO_PROPOSTAS", valor: "ligado" }] : [],
          error: null,
        };
      }
      if (tabela === "organization_modules") {
        return cena.erroLinhas
          ? { data: null, error: { message: cena.erroLinhas, code: "XX000" } }
          : {
              data: (cena.linhas ?? []).filter((l) => l.organization_id === filtros.organization_id),
              error: null,
            };
      }
      if (tabela === "crm_proposals") {
        if (escrita !== null) {
          const ids = (filtros.id as string[] | undefined) ?? [];
          const alvo = ids.filter((id) => estado.get(id) === "enviando");
          for (const id of alvo) {
            estado.set(id, "rascunho");
            revertidas.push(id);
          }
          return { data: alvo.map((id) => ({ id })), error: null };
        }
        return {
          data: (cena.presas ?? []).filter((p) => estado.get(p.id) === "enviando" && (cursor === null || p.id > cursor)).sort((a, b) => a.id.localeCompare(b.id)).slice(0, limite),
          error: null,
        };
      }
      return { data: [], error: null };
    };

    const api: Record<string, unknown> = {};
    const devolver = () => api;
    api.select = devolver;
    api.not = devolver;
    api.lt = devolver;
    api.limit = (max: number) => { limite = max; return api; };
    api.order = devolver;
    api.gt = (_coluna: string, id: string) => { cursor = id; return api; };
    api.in = (coluna: string, valor: unknown) => {
      filtros[coluna] = valor;
      return api;
    };
    api.eq = (coluna: string, valor: unknown) => {
      filtros[coluna] = valor;
      return api;
    };
    api.update = (dados: Record<string, unknown>) => {
      escrita = dados;
      return api;
    };
    api.insert = async (linha: { organization_id: string }) => {
      avisos.push(linha);
      return { error: null };
    };
    api.maybeSingle = async () => ({ data: null, error: null });
    api.then = (ok: (v: unknown) => unknown, falhou?: (e: unknown) => unknown) =>
      Promise.resolve(resolver()).then(ok, falhou);
    return api;
  }

  return { admin: { from: (tabela: string) => consulta(tabela) }, lidas, revertidas, avisos };
}

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const presa = (id: string, org: string): PresaNaCena => ({ id, organization_id: org, message_id: null });

/** O portão do piso ocioso é o REAL: semeia o retrato com trabalho em tudo. */
function retratoComTrabalho(): void {
  semearRetrato(Object.fromEntries(RECURSOS_DO_CRON.map((r) => [r, true])) as Record<RecursoDoCron, boolean>);
}

afterEach(() => {
  esquecerRetrato();
});

describe("GET /api/v1/cron/proposta-travada — a rodada por empresa (#4871)", () => {
  it("instalação desligada: não destrava nada e não lê proposta nenhuma", async () => {
    retratoComTrabalho();
    const cena = adminDaRodada({ presas: [presa("p-a", A)], instalacaoLigada: false });
    h.admin.mockReturnValue(cena.admin);

    const res = await GET({} as never);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { pulado: "modulo_desligado" } });
    expect(cena.lidas).not.toContain("crm_proposals");
    expect(cena.revertidas).toEqual([]);
  });

  it("MESMA execução: a empresa que desligou `propostas` continua presa, a ligada volta a rascunho", async () => {
    retratoComTrabalho();
    const cena = adminDaRodada({
      presas: [presa("p-a", A), presa("p-b", B)],
      instalacaoLigada: true,
      linhas: [{ organization_id: A, modulo: "propostas", estado: "desligado" }],
    });
    h.admin.mockReturnValue(cena.admin);

    const res = await GET({} as never);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { revertidas: 1, organizations: 1 } });
    expect(cena.revertidas).toEqual(["p-b"]);
    expect(cena.avisos.map((a) => a.organization_id)).toEqual([B]);
  });

  it("empresa SEM linha herda a instalação: as duas voltam a rascunho", async () => {
    retratoComTrabalho();
    const cena = adminDaRodada({ presas: [presa("p-a", A), presa("p-b", B)], instalacaoLigada: true, linhas: [] });
    h.admin.mockReturnValue(cena.admin);

    const res = await GET({} as never);

    expect(await res.json()).toMatchObject({ data: { revertidas: 2, organizations: 2 } });
    expect(cena.revertidas.sort()).toEqual(["p-a", "p-b"]);
  });

  it("falha de leitura das linhas da empresa não destrava ninguém", async () => {
    retratoComTrabalho();
    const cena = adminDaRodada({
      presas: [presa("p-a", A)],
      instalacaoLigada: true,
      linhas: [{ organization_id: A, modulo: "propostas", estado: "ligado" }],
      erroLinhas: "permission denied for table organization_modules",
    });
    h.admin.mockReturnValue(cena.admin);

    const res = await GET({} as never);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { revertidas: 0 } });
    expect(cena.revertidas).toEqual([]);
    expect(cena.avisos).toEqual([]);
  });
});

describe("a crash at each step of a send: never stuck, never a second send", () => {
  function banco(mensagens: Record<string, unknown>[], proposta: Record<string, unknown> = {}) {
    const linhas: Record<string, Record<string, unknown>[]> = {
      crm_proposals: [
        {
          id: "p1", organization_id: "org", status: "enviando", message_id: null, lead_id: "l1",
          contact_id: "c1", numero: 7, ano: 2026, total_cents: 900, valid_until: null,
          updated_at: "2026-01-01T00:00:00Z", ...proposta,
        },
      ],
      crm_proposal_items: [{ id: "i1", organization_id: "org", proposal_id: "p1" }],
      crm_leads: [{ id: "l1", organization_id: "org", value_cents: 100 }],
      messages: mensagens,
      agent_inbox_items: [],
    };
    const admin = {
      from: (tabela: string) => {
        const filtros: ((l: Record<string, unknown>) => boolean)[] = [];
        let patch: Record<string, unknown> | null = null;
        const valor = (l: Record<string, unknown>, c: string) =>
          c === "metadata->>proposal_id" ? (l.metadata as { proposal_id?: string })?.proposal_id : l[c];
        const rodar = () => {
          const achadas = (linhas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
          if (patch) for (const l of achadas) Object.assign(l, patch);
          return { data: achadas.map((l) => ({ ...l })), count: achadas.length, error: null };
        };
        const q: Record<string, unknown> = {};
        for (const m of ["select", "lt", "limit", "gte", "order"]) q[m] = () => q;
        q.eq = (c: string, v: unknown) => (filtros.push((l) => !(c in l) || l[c] === v), q);
        q.in = (c: string, v: unknown[]) => (filtros.push((l) => v.includes(valor(l, c))), q);
        q.update = (p: Record<string, unknown>) => ((patch = p), q);
        q.insert = async () => ({ error: null });
        q.maybeSingle = async () => ({ data: rodar().data[0] ?? null, error: null });
        q.then = (ok: (r: unknown) => unknown) => ok(rodar());
        return q;
      },
    };
    return { admin: admin as never, linhas };
  }
  const mensagem = (status: string, extra: Record<string, unknown> = {}) => ({
    id: "m1",
    organization_id: "org",
    status,
    external_id: null,
    created_at: "2026-01-01T00:00:01Z",
    sent_by_user_id: "u1",
    conversation_id: "conv",
    direction: "outbound",
    type: "document",
    body: "Segue a proposta",
    metadata: { proposal_id: "p1" },
    ...extra,
  });
  const rodar = async (mensagens: Record<string, unknown>[], proposta?: Record<string, unknown>) => {
    const b = banco(mensagens, proposta);
    await recuperarPropostasTravadas(b.admin, new Date(), "r", async () => true);
    return { proposta: b.linhas.crm_proposals![0]!, mensagem: b.linhas.messages![0] };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    h.gravarValor.mockResolvedValue(true);
    h.agendaRetornoNoCrm.mockResolvedValue({ ok: true, retorno: { id: "r1" } });
  });

  it("cut after the claim, before the message row: back to draft", async () => {
    expect((await rodar([])).proposta.status).toBe("rascunho");
  });

  it("cut between writing the message and calling the channel: the message fails and the proposal is a draft again", async () => {
    const r = await rodar([mensagem("queued")]);
    expect(r.proposta.status).toBe("rascunho");
    expect(r.mensagem!.status).toBe("failed");
    expect(h.gravarValor).not.toHaveBeenCalled();
  });

  it("the echo of the send is in the conversation: closed as sent, not failed", async () => {
    const echo = mensagem("sent", { id: "echo", external_id: "wa-1", sent_via: "external_device", metadata: {}, created_at: "2026-01-01T00:00:03Z" });
    const r = await rodar([mensagem("queued"), echo]);
    expect(r.proposta.status).toBe("enviada");
    expect(r.mensagem!.status).toBe("sent");
  });

  it("another text in the conversation is not the echo", async () => {
    const other = mensagem("sent", { id: "o", external_id: "wa-2", sent_via: "external_device", metadata: {}, body: "obrigado" });
    expect((await rodar([mensagem("queued"), other])).proposta.status).toBe("rascunho");
  });

  it("a proposal without caption: only the file of this proposal is the echo", async () => {
    const eco = (filename: string) =>
      mensagem("sent", { id: "o", external_id: "wa-3", sent_via: "external_device", body: null, metadata: { media_filename: filename } });
    const enviada = mensagem("queued", { body: null });
    expect((await rodar([enviada, eco("tabela-de-precos.pdf")])).proposta.status).toBe("rascunho");
    expect((await rodar([mensagem("queued", { body: null }), eco("p1.pdf")])).proposta.status).toBe("enviada");
  });

  it("a text with the same words is not the echo of a document", async () => {
    const texto = mensagem("sent", { id: "t", external_id: "wa-4", type: "text", sent_via: "external_device", metadata: {} });
    expect((await rodar([mensagem("queued"), texto])).proposta.status).toBe("rascunho");
  });

  it("in doubt it waits for a person, saying it may have gone out", async () => {
    const r = await rodar([mensagem("queued")]);
    expect(r.proposta.ultima_falha_envio).toContain("pode ter saído");
    expect(r.mensagem).toMatchObject({ error_message: expect.stringContaining("pode ter saído") });
  });

  it.each([["with", { message_id: "m1" }], ["without", {}]])(
    "a run that died after failing the message, %s the id recorded: the doubt is still told",
    async (_nome, proposta) => {
      const r = await rodar([mensagem("failed", { error_code: "send_timeout" })], proposta);
      expect(r.proposta.status).toBe("rascunho");
      expect(r.proposta.ultima_falha_envio).toContain("pode ter saído");
    },
  );

  it("the send confirms between the read and the write: the message is not marked failed", async () => {
    const b = banco([mensagem("queued")]);
    const original = (b.admin as unknown as { from: (t: string) => Record<string, unknown> }).from;
    (b.admin as unknown as { from: unknown }).from = (tabela: string) => {
      const q = original(tabela);
      const update = q.update as (p: Record<string, unknown>) => unknown;
      q.update = (p: Record<string, unknown>) => {
        if (tabela === "messages" && p.status === "failed") b.linhas.messages![0]!.status = "sent";
        return update(p);
      };
      return q;
    };
    await recuperarPropostasTravadas(b.admin, new Date(), "r", async () => true);
    expect(b.linhas.messages![0]!.status).toBe("sent");
    expect(b.linhas.crm_proposals![0]!.status).toBe("enviando");
  });

  it("a proposal already decided is not closed again", async () => {
    const b = banco([], { status: "aceita" });
    const closed = await fecharEnvioDaProposta(b.admin, {
      orgId: "org",
      proposta: b.linhas.crm_proposals![0] as never,
      messageId: "m1",
      sentAt: "2026-01-01T00:00:02Z",
      actorUserId: null,
      temItens: true,
      requestId: "r",
    });
    expect(closed).toBeNull();
    expect(b.linhas.crm_proposals![0]!.status).toBe("aceita");
    expect(h.emitLeadActivity).not.toHaveBeenCalled();
  });

  it("the same cut when `message_id` had been recorded", async () => {
    const r = await rodar([mensagem("queued")], { message_id: "m1" });
    expect(r.proposta.status).toBe("rascunho");
    expect(r.mensagem!.status).toBe("failed");
  });

  it("queued with a reason has an owner for the retry: keeps waiting", async () => {
    const r = await rodar([mensagem("queued", { metadata: { proposal_id: "p1", queued_reason: "channel_429" } })]);
    expect(r.proposta).toMatchObject({ status: "enviando", message_id: "m1" });
  });

  it.each(["channel_session_not_working", "channel_not_configured"])(
    "a person's message waiting on %s past the deadline fails, and the draft says why",
    async (queued_reason) => {
      const r = await rodar([mensagem("queued", { sent_via: "user", metadata: { proposal_id: "p1", queued_reason } })]);
      expect(r.mensagem).toMatchObject({ status: "failed", error_code: queued_reason });
      expect(r.proposta.status).toBe("rascunho");
      expect(r.proposta.ultima_falha_envio).toContain("WhatsApp");
      expect(r.proposta.ultima_falha_envio).toBe(r.mensagem!.error_message);
    },
  );

  it("a stopped channel sent nothing, even with a look-alike in the conversation", async () => {
    const echo = mensagem("sent", { id: "echo", external_id: "wa-5", sent_via: "external_device", metadata: {} });
    const person = mensagem("queued", { sent_via: "user", metadata: { proposal_id: "p1", queued_reason: "channel_not_configured" } });
    expect((await rodar([person, echo])).proposta.status).toBe("rascunho");
  });

  it("an automated message on a stopped channel is re-sent by the watchdog: keeps waiting", async () => {
    const r = await rodar([
      mensagem("queued", { sent_via: "automation", metadata: { proposal_id: "p1", queued_reason: "channel_session_not_working" } }),
    ]);
    expect(r.proposta.status).toBe("enviando");
    expect(r.mensagem!.status).toBe("queued");
  });

  it("a row touched just now is a retry in flight: left alone", async () => {
    const r = await rodar([mensagem("queued", { updated_at: new Date().toISOString() })]);
    expect(r.proposta.status).toBe("enviando");
    expect(r.mensagem!.status).toBe("queued");
  });

  it("an earlier failed attempt does not decide the current one", async () => {
    const r = await rodar([mensagem("failed", { id: "velha" }), mensagem("sent")]);
    expect(r.proposta).toMatchObject({ status: "enviada", message_id: "m1" });
  });

  it.each(["sent", "delivered", "read"])(
    "cut after the message left (%s): same closing as a normal send",
    async (status) => {
      const r = await rodar([mensagem(status)]);
      expect(r.proposta).toMatchObject({ status: "enviada", message_id: "m1", sent_by_user_id: "u1", retorno_id: "r1" });
      expect(h.gravarValor).toHaveBeenCalledWith(expect.anything(), { organizationId: "org", leadId: "l1", totalCents: 900 });
      expect(h.emitLeadActivity).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: "proposal_sent" }));
      expect(h.agendaRetornoNoCrm).toHaveBeenCalled();
    },
  );

  it("the cut recorded as queued with the provider id already known counts as sent", async () => {
    expect((await rodar([mensagem("queued", { external_id: "w1" })])).proposta.status).toBe("enviada");
  });
});
