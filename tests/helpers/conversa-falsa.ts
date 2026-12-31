/**
 * In-memory stand-in for the CRM tables the external-data tools read in an agent turn.
 * It applies the filters, the ordering and the selected columns, and `maybeSingle` fails on
 * more than one row, so a missing filter, column or limit changes the result.
 */
import type { McpContext } from "@/lib/mcp/types";

type Linha = Record<string, unknown>;

export interface Cenario {
  messages: Linha[];
  conversations: Linha[];
  contacts: Linha[];
  external_db_connections_safe: Linha[];
  external_db_connections: Linha[];
  channel_sessions: Linha[];
  contact_phones: Linha[];
  /** Table whose reads fail. */
  falha?: string;
}

export const ORG = "org-1";
export const CONTATO = "contato-1";
export const CONVERSA = "conversa-1";

export const haMinutos = (minutos: number) => new Date(Date.now() - minutos * 60_000).toISOString();

export function mensagemRecebida(numero: string | null, extra: Linha = {}): Linha {
  return {
    id: "msg-1",
    organization_id: ORG,
    conversation_id: CONVERSA,
    contact_id: CONTATO,
    direction: "inbound",
    type: "text",
    metadata: numero ? { remetente_comprovado: numero } : {},
    sent_at: haMinutos(1),
    created_at: haMinutos(1),
    ...extra,
  };
}

export function cenario(telefone: string | null, mensagens: Linha[]): Cenario {
  // Decoys: rows of another record or organization, each differing from the real one in a
  // single column, so dropping any filter of a read changes the result.
  const isca = (extra: Linha) => mensagemRecebida(null, { sent_at: haMinutos(0), created_at: haMinutos(0), ...extra });
  const conversa = { id: CONVERSA, organization_id: ORG, contact_id: CONTATO, is_group: false };
  const ficha = { id: CONTATO, organization_id: ORG, phone_number: telefone, email: "ana@loja.test" };
  const extra = { organization_id: ORG, contact_id: CONTATO, phone_number: "+351966666666" };
  return {
    messages: [
      ...mensagens,
      isca({ id: "msg-other-conversation", conversation_id: "conversa-isca" }),
      isca({ id: "msg-other-organization", organization_id: "org-isca" }),
    ],
    conversations: [conversa, { ...conversa, id: "conversa-isca" }, { ...conversa, organization_id: "org-isca" }],
    contacts: [ficha, { ...ficha, id: "contato-isca" }, { ...ficha, organization_id: "org-isca" }],
    external_db_connections_safe: [{ id: "conn-1", organization_id: ORG, enabled: true, label: "Loja" }],
    external_db_connections: [],
    channel_sessions: [],
    contact_phones: [
      { ...extra, contact_id: "contato-isca" },
      { ...extra, organization_id: "org-isca" },
    ],
  };
}

export function bancoDaConversa(dados: Cenario) {
  const from = (tabela: keyof Omit<Cenario, "falha">) => {
    let linhas = [...dados[tabela]];
    const ordens: Array<[string, boolean]> = [];
    let limite = Infinity;
    let colunas: string[] | null = null;
    const resultado = () => {
      if (dados.falha === tabela) return { data: null, error: { message: "boom" } };
      const ordenadas = [...linhas].sort((a, b) => {
        for (const [coluna, asc] of ordens) {
          const diferenca = String(a[coluna]).localeCompare(String(b[coluna]));
          if (diferenca !== 0) return asc ? diferenca : -diferenca;
        }
        return 0;
      });
      const escolhidas = ordenadas.slice(0, limite);
      return {
        data: colunas ? escolhidas.map((l) => Object.fromEntries(colunas!.map((c) => [c, l[c]]))) : escolhidas,
        error: null,
      };
    };
    /** A column, or a `metadata->>key` text value; absent is NULL. */
    const valorDe = (linha: Linha, coluna: string): unknown => {
      const [base, chave] = coluna.split("->>");
      if (!chave) return linha[coluna] ?? null;
      const valor = (linha[base!] as Linha | null)?.[chave];
      return valor == null ? null : String(valor);
    };
    const filtrar = (coluna: string, passa: (valor: unknown) => boolean) => (
      (linhas = linhas.filter((l) => passa(valorDe(l, coluna)))),
      q
    );
    const q = {
      select: (lista?: string) => (
        (colunas = lista && lista !== "*" ? lista.split(",").map((c) => c.trim()) : null),
        q
      ),
      eq: (coluna: string, valor: unknown) => filtrar(coluna, (v) => v === valor),
      // As in SQL, NULL is neither different from nor outside of anything.
      neq: (coluna: string, valor: unknown) => filtrar(coluna, (v) => v !== null && v !== valor),
      in: (coluna: string, valores: unknown[]) => filtrar(coluna, (v) => valores.includes(v)),
      not: (coluna: string, operador: string, lista: string) => {
        if (operador !== "in") throw new Error(`unsupported operator: ${operador}`);
        // PostgREST list syntax, every value quoted.
        if (!/^\("[^"]*"(,"[^"]*")*\)$/.test(lista)) throw new Error(`malformed list: ${lista}`);
        const fora = lista.slice(2, -2).split('","');
        return filtrar(coluna, (v) => v !== null && !fora.includes(v as string));
      },
      order: (coluna: string, opcoes?: { ascending?: boolean }) => (ordens.push([coluna, opcoes?.ascending !== false]), q),
      limit: (n: number) => ((limite = n), q),
      maybeSingle: async () => {
        const r = resultado();
        if ((r.data?.length ?? 0) > 1) return { data: null, error: { message: "multiple rows" } };
        return { data: r.data?.[0] ?? null, error: r.error };
      },
      then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) => Promise.resolve(resultado()).then(ok, falha),
    };
    return q;
  };
  return { from };
}

/** The context of an agent turn, as the runtime builds it. */
export function ctxDoTurno(dados: Cenario, extra: Partial<McpContext> = {}): McpContext {
  return {
    organizationId: ORG,
    role: "ai_operator",
    actor: { type: "ai_agent", id: "agent-1" },
    apiTokenId: "tok-1",
    requestId: "req-1",
    turnoDoAgente: true,
    contatoDoTurno: CONTATO,
    conversaDaIdentidade: CONVERSA,
    supabase: bancoDaConversa(dados),
    ...extra,
  } as unknown as McpContext;
}
