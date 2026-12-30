/**
 * O LEMBRETE DA AGENDA CARIMBA ANTES DE ENVIAR, E NÃO ENVIA SE O CARIMBO FALHA
 * (issue #2223).
 *
 * Carimbo depois do envio transformava qualquer falha no meio em REENVIO na
 * varredura seguinte (medido: a mesma mensagem às 18:35:01 e às 18:40:01).
 * Este arquivo prende o comportamento, não a posição no fonte: um teste de
 * `indexOf` fica verde se alguém tornar o `if (erroCarimbo)` inalcançável.
 *
 * Arnês: o mesmo PostgREST falso de `lembrete-pula-org-parada.test.ts`, com o
 * `update` registrado na mesma linha do tempo que o envio.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  enviar: vi.fn(),
  ordem: [] as string[],
  carimbos: [] as Array<Record<string, unknown>>,
  erroNoCarimbo: null as { message: string } | null,
  ultimoCarimbo: null as string | null,
}));

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: mocks.enviar }));
vi.mock("@/lib/automation/start-conversation", () => ({ ensureConversation: async () => "conversa-1" }));
vi.mock("@/lib/automation/janela-do-canal", () => ({ adiarAteAJanelaAbrir: async () => null }));
const teto = vi.hoisted(() => ({ allowed: true, semVagaAoReservar: null as null | (() => void) }));
vi.mock("@/lib/automation/throttle", () => ({ espacarEnvio: async () => {}, checkDailyLimit: async (_a: unknown, _o: string, _c: string, opcoes?: { reservar?: boolean }) => {
  if (opcoes?.reservar && teto.semVagaAoReservar) {
    teto.semVagaAoReservar();
    return { allowed: false };
  }
  return teto;
} }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async () => ({ data: 0, error: null }),
    from: (tabela: string) => {
      const unico: Record<string, unknown> = {
        contacts: { id: "contato-1", name: "Ana", display_name: null, phone_number: "+5531999998888", is_blocked: false },
        channel_sessions: { id: "canal-1", provider: "waha", status: "WORKING", archived_at: null },
        organizations: { timezone: "America/Sao_Paulo", locale: "pt-BR" },
      };
      let valoresDoCarimbo: Record<string, unknown> | null = null;
      let compararCarimbo = false;
      let carimboEsperado: unknown;
      const c: Record<string, unknown> = {};
      for (const m of ["select", "not", "gt", "lte", "order", "limit", "or"]) c[m] = () => c;
      const filtro = (coluna: string, valor: unknown) => {
        if (coluna === "reminder_sent_at") {
          compararCarimbo = true;
          carimboEsperado = valor;
        }
        return c;
      };
      c.eq = filtro;
      c.is = filtro;
      c.update = (valores: Record<string, unknown>) => {
        if (tabela === "calendar_appointments") valoresDoCarimbo = valores;
        return c;
      };
      c.maybeSingle = async () => ({ data: unico[tabela] ?? null, error: null });
      c.then = (r: (v: unknown) => unknown) => {
        if (valoresDoCarimbo) {
          mocks.ordem.push("carimbo");
          mocks.carimbos.push(valoresDoCarimbo);
          if (mocks.erroNoCarimbo) return Promise.resolve({ data: null, error: mocks.erroNoCarimbo }).then(r);
          if (compararCarimbo && carimboEsperado !== mocks.ultimoCarimbo) {
            return Promise.resolve({ data: [], error: null }).then(r);
          }
          mocks.ultimoCarimbo = valoresDoCarimbo.reminder_sent_at as string;
          return Promise.resolve({ data: [{ id: compromisso.id, reminder_sent_at: mocks.ultimoCarimbo }], error: null }).then(r);
        }
        return Promise.resolve({
          data: tabela === "calendar_appointments"
            ? [{ ...compromisso, reminder_sent_at: mocks.ultimoCarimbo }]
            : tabela === "channel_sessions" ? [unico.channel_sessions] : null,
          error: null,
        }).then(r);
      };
      return c;
    },
  }),
}));

import { GET } from "@/app/api/v1/cron/agenda-reminder/route";

const pedido = () => new Request("http://localhost/api/v1/cron/agenda-reminder") as never;
const compromisso = {
  id: "c-1", organization_id: "org-1", contact_id: "contato-1", title: "Retorno",
  starts_at: new Date(Date.now() + 30 * 60_000).toISOString(), created_at: null, location_details: null,
  reminder_sent_offsets_minutes: null, organizations: { status: "active" },
  calendar_event_types: {
    organization_id: "org-1", name: "Consulta", reminder_enabled: true, reminder_minutes_before: 60, reminder_extra_offsets_minutes: null,
    reminder_template_name: null, reminder_body: null, reminder_bodies: null, location_details: null,
  },
};

beforeEach(() => {
  mocks.ordem.length = 0;
  mocks.carimbos.length = 0;
  mocks.erroNoCarimbo = null;
  teto.allowed = true;
  teto.semVagaAoReservar = null;
  mocks.ultimoCarimbo = null;
  mocks.enviar.mockReset();
  mocks.enviar.mockImplementation(async () => {
    mocks.ordem.push("enviar");
    return { id: "msg-1", status: "queued" };
  });
});

describe("agenda-reminder × carimbo antes do envio (#2223)", () => {
  it("caminho feliz: carimba o degrau e só depois envia", async () => {
    const { data } = await (await GET(pedido())).json();
    expect(mocks.ordem).toEqual(["carimbo", "enviar"]);
    expect(mocks.carimbos[0]).toMatchObject({ reminder_sent_offsets_minutes: [60] });
    expect(data.enviados).toBe(1);
  });

  it("number over its daily cap: no stamp and no send, so it is tried again", async () => {
    teto.allowed = false;
    const { data } = await (await GET(pedido())).json();
    expect(mocks.ordem).toEqual([]);
    expect(data.motivos.teto_diario).toBe(1);
  });

  it("last slot taken after the stamp: gives back its own stamp", async () => {
    const anterior = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    mocks.ultimoCarimbo = anterior;
    teto.semVagaAoReservar = () => {};
    const { data } = await (await GET(pedido())).json();
    expect(data.motivos.teto_diario).toBe(1);
    expect(mocks.ultimoCarimbo).toBe(anterior);
  });

  it("gives nothing back over a stamp written by another round meanwhile", async () => {
    const deOutraRonda = "2099-01-01T00:00:00.000Z";
    teto.semVagaAoReservar = () => {
      mocks.ultimoCarimbo = deOutraRonda;
    };
    await GET(pedido());
    expect(mocks.ultimoCarimbo).toBe(deOutraRonda);
  });

  it.each([null, new Date(Date.now() - 2 * 60 * 60_000).toISOString()])(
    "only one overlapping cron round sends the pending reminder (previous stamp %s)",
    async (carimbo) => {
      mocks.ultimoCarimbo = carimbo;
      const respostas = await Promise.all([GET(pedido()), GET(pedido())]);
      const corpos = await Promise.all(respostas.map((resposta) => resposta.json()));
      expect(mocks.enviar).toHaveBeenCalledTimes(1);
      expect(corpos.map((corpo) => corpo.data.enviados).sort()).toEqual([0, 1]);
      expect(corpos.some((corpo) => corpo.data.motivos.carimbo_desatualizado === 1)).toBe(true);
    },
  );

  it("carimbo recusado pelo banco: não envia, e a rodada conta carimbo_falhou", async () => {
    mocks.erroNoCarimbo = { message: "permission denied" };
    const { data } = await (await GET(pedido())).json();
    expect(mocks.enviar).not.toHaveBeenCalled();
    expect(data.enviados).toBe(0);
    expect(data.motivos.carimbo_falhou).toBe(1);
  });

  it("envio que falha depois do carimbo: o degrau já estava carimbado, e não há segundo carimbo", async () => {
    mocks.enviar.mockImplementation(async () => {
      mocks.ordem.push("enviar");
      throw new Error("waha fora");
    });
    const { data } = await (await GET(pedido())).json();
    expect(mocks.ordem).toEqual(["carimbo", "enviar"]);
    expect(data.motivos.erro_no_envio).toBe(1);
  });
});
