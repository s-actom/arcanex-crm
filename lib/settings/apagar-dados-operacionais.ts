import type { SupabaseClient } from "@supabase/supabase-js";

import { semFichaNoCursor } from "@/lib/channels/historico/cursor-sem-ficha";

/**
 * Reset dos dados de TESTE de uma organização (tela "Limpar dados de teste") — o motor da "Zona de
 * perigo" de Configurações › Organização.
 *
 * Extraído da contribuição de um contribuidor (PR #556). O original delegava tudo
 * a uma RPC `fn_apagar_dados_operacionais_da_organizacao` que **não existia em
 * lugar nenhum do repositório** — nem em `supabase/migrations/`, nem no
 * `baseline.sql`. Aqui o apagamento é feito pelo próprio app, o que evita criar
 * uma `security definer` nova em `public` cujo ÚNICO parâmetro de seleção de
 * linha é a organização — exatamente a forma que a doutrina de migrations
 * (cabeçalho da 0167) descreve como porta de adulteração.
 *
 * ── Por que a ORDEM é código e não estilo ────────────────────────────────────
 * Três FKs para `contacts` são ON DELETE RESTRICT (medido no baseline aplicado:
 * `messages.contact_id`, `conversations.contact_id`,
 * `calendar_appointments.contact_id`). Apagar `contacts` antes deles devolve
 * 23503 e o reset morre pela metade. O resto do grafo é CASCADE ou SET NULL, e
 * o Postgres cuida — por isso a lista abaixo é curta de propósito: ela é o
 * conjunto MÍNIMO de raízes, não a lista de tudo que some.
 *
 * O que some junto, por CASCADE (não precisa estar na lista, e não deve):
 *   de `conversations` → agent_cases, conversation_notes,
 *     conversation_assignment_events, demanda_conversas, messages
 *   de `contacts` → demandas, lead_state, lead_state_transitions,
 *     lead_checkpoints, lead_notes, followup_enrollments, send_ledger,
 *     job_queue, cron_jobs, before_send_traces, contact_field_proposals
 *   de `crm_leads` → crm_lead_activities, crm_lead_links, crm_lead_scores,
 *     crm_lead_risk_states, crm_lead_reactivations
 *
 * ⚠️ FORA desta lista, de propósito: a prospecção (`prospecting_campaigns` /
 * `prospecting_candidates`). Candidato com `suppression_salt` é a TOMBA de quem
 * exerceu opt-out ou exclusão (migration 0370) e é ela que recusa reimportar a
 * pessoa; apagar a campanha leva a tomba por cascata. Entra num PR próprio, que
 * apague só o que não é supressão.
 *
 * O que SOBREVIVE de propósito (e é o ponto da feature): usuários, convites,
 * a organização e suas configurações, funis e etapas, agentes de IA e suas
 * credenciais, canais de WhatsApp, tokens de API, `api_audit_log` (append-only)
 * e `lgpd_requests` (registro legal — a FK para contato é SET NULL).
 */

/** Uma raiz do apagamento: a tabela e por que ela vem nesta posição. */
interface Raiz {
  readonly tabela: TabelaOperacional;
  readonly porque: string;
}

export type TabelaOperacional =
  | "messages"
  | "conversations"
  | "calendar_appointments"
  | "orders"
  // D10: `crm_proposals` tem FK SET NULL (não mais CASCADE) para lead e
  // contato — sem raiz própria aqui, uma proposta enviada ficaria órfã PARA
  // SEMPRE num reset "total" da organização, e o PDF dela continuaria
  // ocupando o bucket sem nenhuma linha apontando pra ele.
  | "crm_proposals"
  // A tarefa liga ao contato e ao negócio com SET NULL (não CASCADE). Sem raiz
  // própria, o reset apagava os dois e a tarefa ficava órfã na organização.
  | "crm_tasks"
  // A venda tem um CHECK (`vendas_registradas_dono`: lead_id OU contact_id) e as duas FKs são
  // SET NULL. Com a venda ainda de pé, apagar o negócio e depois o contato zera as duas colunas
  // e o banco recusa (23514): o reset parava no meio, com os negócios já apagados.
  | "vendas_registradas"
  // Recebimentos, capturas de formulário/webhook e ligações são dado do lead (telefone, e-mail,
  // transcrição): ligam ao contato/negócio com SET NULL e sobravam depois do reset.
  | "pagamento_recebimentos"
  | "webhook_lead_captures"
  | "voice_calls"
  | "crm_leads"
  | "contacts"
  // A22 (issue #4887): o módulo "Empresas e pessoas" nasceu depois do reset, e a
  // base de teste deixava empresas, pessoas e lotes de importação para trás.
  | "import_batches"
  | "people"
  | "companies"
  // Copies of names and phones; the screen lists no line for them, only the records they copy.
  | "agent_inbox_items"
  | "idempotency_keys"
  | "outbound_copies"
  | "event_log";

/**
 * A ordem é a do apagamento e é significativa: quem tem FK RESTRICT para
 * `contacts` precisa sair antes dele.
 */
export const RAIZES_DO_APAGAMENTO: readonly Raiz[] = [
  { tabela: "messages", porque: "FK RESTRICT para contacts" },
  { tabela: "conversations", porque: "FK RESTRICT para contacts" },
  { tabela: "calendar_appointments", porque: "FK RESTRICT para contacts" },
  { tabela: "orders", porque: "FK SET NULL para contacts; ninguém a referencia" },
  { tabela: "crm_proposals", porque: "FK SET NULL para contacts e crm_leads (D10) — raiz própria" },
  { tabela: "crm_tasks", porque: "FK SET NULL para contacts e crm_leads: sem raiz própria a tarefa sobrevive órfã" },
  { tabela: "vendas_registradas", porque: "CHECK exige lead OU contato: tem de sair ANTES dos dois, senão o SET NULL do segundo é recusado (23514)" },
  { tabela: "pagamento_recebimentos", porque: "FK SET NULL para crm_leads e conversations: dado do lead, sobrava órfão" },
  { tabela: "webhook_lead_captures", porque: "FK SET NULL para crm_leads e contacts: guarda nome, telefone e e-mail captados" },
  { tabela: "voice_calls", porque: "FK SET NULL para crm_leads e contacts: guarda telefone e transcrição" },
  { tabela: "crm_leads", porque: "FK SET NULL para contacts" },
  { tabela: "contacts", porque: "a raiz do grafo do atendimento — vem depois de quem o referencia" },
  // A22. Nenhuma FK RESTRICT aponta para as três abaixo (medido no baseline:
  // `company_people` cai em CASCADE com a empresa ou a pessoa; `contacts.person_id`,
  // `contacts.company_id` e `import_rows.company_id/person_id` são SET NULL; as
  // `import_rows` caem em CASCADE com o lote). Vêm DEPOIS de `contacts` só para o
  // `set null` não reescrever linha que a linha seguinte vai apagar.
  { tabela: "import_batches", porque: "as import_rows caem em CASCADE com o lote" },
  { tabela: "people", porque: "company_people cai em CASCADE; contacts.person_id é SET NULL" },
  { tabela: "companies", porque: "company_people cai em CASCADE; contacts.company_id é SET NULL" },
  // Copies of names and phones. Last: the deletes above write events and notices of their own.
  { tabela: "agent_inbox_items", porque: "the notice title and body quote the customer" },
  { tabela: "idempotency_keys", porque: "the stored response repeats the record" },
  { tabela: "outbound_copies", porque: "the sent text, no link to the contact" },
  { tabela: "event_log", porque: "payload.body_preview; a worker holding a deleted event updates zero rows" },
] as const;

interface Filtros {
  not(coluna: string, operador: string, valor: unknown): Filtros;
  or(expressao: string): Filtros;
}

/** Rows the wipe keeps: erasure requests still being served, work that outlives it, the platform's own receipts. */
function soOQueSai<Q>(tabela: TabelaOperacional, consulta: Q): Q {
  const q = consulta as unknown as Filtros;
  const filtrada =
    tabela === "event_log"
      ? q.not("event_type", "like", "lgpd.%").not("event_type", "eq", "knowledge_source.updated").not("event_type", "eq", "nuvemshop.product_synced")
      : tabela === "agent_inbox_items"
        ? q.or("ref_kind.is.null,ref_kind.not.in.(lgpd_request,lgpd_apagamento)")
        : tabela === "idempotency_keys"
          ? q.not("tenant_creation_trusted", "is", true)
          : q;
  return filtrada as unknown as Q;
}

export type ContagensApagadas = Record<TabelaOperacional, number>;

export interface FalhaAoApagar {
  readonly tabela: TabelaOperacional | "webhook_events_log" | "importacoes_de_historico" | "hotelaria_reservas";
  readonly mensagem: string;
}

interface OQueSaiu {
  readonly counts: ContagensApagadas;
  readonly pdfsRemovidos: number;
  /** The proposal PDFs could not all be removed: running it again does the rest. */
  readonly pdfsPorRemover: boolean;
}

export type ResultadoDoApagamento =
  | (OQueSaiu & { readonly ok: true })
  | (OQueSaiu & { readonly ok: false; readonly falha: FalhaAoApagar });

/**
 * Rows per DELETE: a call has 8 s, and everything the rows drag along runs inside it. Measured with
 * 300 000 records: 5000 records with their history take 4 to 7 s.
 */
const LINHAS_POR_PASSO = 2000;
/** Common proxies cut a request at 60 s; stopping first is what lets the screen say it. */
const PRAZO_DA_LIMPEZA_MS = 45_000;
/** `statement_timeout`: the batch was rolled back whole, a smaller one may fit. */
const PRAZO_ESGOTADO = "57014";
/** The erasure queue was changing the same rows: the batch was rolled back whole, the same one goes again. */
const IMPASSE = "40P01";
/** Somebody wrote about a contact after its history had been deleted. */
const AINDA_REFERENCIADA = "23503";
const HISTORICO_DO_CONTATO = ["messages", "conversations", "calendar_appointments"] as const;

/** Empties one table for one organization, in batches by id, adding what went to `counts`. Returns the error, if any. */
async function apagarTabela(
  client: SupabaseClient,
  tabela: TabelaOperacional,
  organizationId: string,
  ate: number,
  counts: ContagensApagadas,
): Promise<string | null> {
  let passo = LINHAS_POR_PASSO;
  for (;;) {
    if (Date.now() > ate) return "time_budget_spent";
    const { data: limite, error: erroAoLer } = await soOQueSai(
      tabela,
      client.from(tabela).select("id").eq("organization_id", organizationId),
    )
      .order("id")
      .range(passo - 1, passo - 1)
      .maybeSingle();
    if (erroAoLer) return erroAoLer.message;

    const apagar = soOQueSai(
      tabela,
      client.from(tabela).delete({ count: "exact" }).eq("organization_id", organizationId),
    );
    const { count, error } = await (limite ? apagar.lte("id", limite.id) : apagar);
    if (error?.code === PRAZO_ESGOTADO && passo > 1) {
      passo = Math.ceil(passo / 4);
      continue;
    }
    if (error?.code === IMPASSE) continue;
    if (error?.code === AINDA_REFERENCIADA && tabela === "contacts") {
      // Messages kept arriving during the wipe: the new history goes first, then this batch again.
      const antes = HISTORICO_DO_CONTATO.reduce((n, h) => n + counts[h], 0);
      for (const historico of HISTORICO_DO_CONTATO) {
        const erro = await apagarTabela(client, historico, organizationId, ate, counts);
        if (erro) return erro;
      }
      if (HISTORICO_DO_CONTATO.reduce((n, h) => n + counts[h], 0) > antes) continue;
    }
    if (error) return error.message;
    counts[tabela] += count ?? 0;
    if (!limite) return null;
    if (!count) return "rows_not_deleted";
  }
}

/**
 * A store notice still open would be replayed after the wipe and bring the order back, name and phone included.
 * Erasure notices of the store stay: they are requests still being served.
 */
async function fecharAvisosDeLoja(client: SupabaseClient, organizationId: string): Promise<string | null> {
  const { error } = await client
    .from("webhook_events_log")
    .update({
      status: "processed",
      error_message: "closed_by_data_wipe",
      processed_at: new Date().toISOString(),
      raw_body: null,
      payload_parsed: null,
      headers: null,
    })
    .eq("organization_id", organizationId)
    .in("provider", ["yampi", "loja_integrada", "nuvemshop"])
    .eq("status", "received")
    .not("event_type", "in", "(customer/redact,store/redact,customer/data_request)");
  return error?.message ?? null;
}

/** The cursor of a stopped history import holds the phone of the chat it was in. */
async function tirarTelefoneDosCursores(client: SupabaseClient, organizationId: string): Promise<string | null> {
  const { data, error } = await client.from("importacoes_de_historico").select("id, cursor").eq("organization_id", organizationId);
  if (error) return error.message;
  for (const { id, cursor } of (data ?? []) as { id: string; cursor: Record<string, unknown> | null }[]) {
    if (!cursor?.fichaChatId) continue;
    const { error: erro } = await client
      .from("importacoes_de_historico")
      .update({ cursor: semFichaNoCursor(cursor) as never })
      .eq("organization_id", organizationId)
      .eq("id", id);
    if (erro) return erro.message;
  }
  return null;
}

/**
 * The hotel module keeps its reservations: dates, room, status and amounts are the business's. What goes is what
 * erasing a guest empties (`fn_hotelaria_redigir_titular`): the notes, and the captured sample of the hotel system.
 * The delivery receipts go too: with them the hotel system sending the same reservation again is answered
 * "repeated", and the guest never comes back. No module, no table.
 */
async function limparReservas(client: SupabaseClient, organizationId: string): Promise<string | null> {
  const recibos = await client.from("hotelaria_recebimentos").delete().eq("organization_id", organizationId);
  if (recibos.error && recibos.error.code !== "PGRST205" && recibos.error.code !== "42P01") return recibos.error.message;
  for (const [tabela, coluna, vazio] of [
    ["hotelaria_reservas", "observacoes", { observacoes: null }],
    ["hotelaria_propriedades", "amostra", { amostra: null, amostra_em: null, capturando_amostra: false }],
  ] as const) {
    const { error } = await client.from(tabela).update(vazio).eq("organization_id", organizationId).not(coluna, "is", null);
    if (error && error.code !== "PGRST205" && error.code !== "42P01") return error.message;
  }
  return null;
}

function contagensZeradas(): ContagensApagadas {
  return {
    messages: 0,
    conversations: 0,
    calendar_appointments: 0,
    orders: 0,
    crm_proposals: 0,
    crm_tasks: 0,
    vendas_registradas: 0,
    pagamento_recebimentos: 0,
    webhook_lead_captures: 0,
    voice_calls: 0,
    crm_leads: 0,
    contacts: 0,
    import_batches: 0,
    people: 0,
    companies: 0,
    agent_inbox_items: 0,
    idempotency_keys: 0,
    outbound_copies: 0,
    event_log: 0,
  };
}

export type ResultadoDaPrevia =
  | { readonly ok: true; readonly counts: ContagensApagadas }
  | { readonly ok: false; readonly falha: FalhaAoApagar };

/**
 * A PRÉVIA do reset: quantas linhas cada raiz tem HOJE na organização, sem
 * apagar nada (A22). É a mesma lista, na mesma ordem e com o mesmo filtro de
 * `organization_id` do apagamento — uma lista própria para a tela viraria uma
 * segunda verdade, e a primeira tabela nova acrescentada às raízes sumiria da
 * prévia. É contagem exata de cabeçalho (`head: true`), sem trazer linha.
 *
 * ⚠️ Falha de contagem NÃO vira zero: a tela diria "nada a apagar" de uma base
 * cheia. Devolve a falha, e a tela mostra que não conseguiu contar.
 */
export async function contarDadosParaLimparDaOrg(
  client: SupabaseClient,
  organizationId: string,
): Promise<ResultadoDaPrevia> {
  const counts = contagensZeradas();
  for (const { tabela } of RAIZES_DO_APAGAMENTO) {
    const { count, error } = await soOQueSai(
      tabela,
      client.from(tabela).select("id", { count: "exact", head: true }).eq("organization_id", organizationId),
    );
    if (error) return { ok: false, falha: { tabela, mensagem: error.message } };
    counts[tabela] = count ?? 0;
  }
  return { ok: true, counts };
}

/**
 * Apaga, NA ORDEM, os dados de atendimento de UMA organização.
 *
 * Todo DELETE carrega `.eq("organization_id", organizationId)` — o client aqui
 * é o de service role, que bypassa RLS, então o filtro é a única coisa que
 * separa uma organização da vizinha. `organizationId` tem de vir da sessão
 * (`resolveActiveOrg`), NUNCA do corpo da requisição.
 *
 * Não é atômico: o PostgREST não expõe transação de várias chamadas. A ordem é
 * escolhida para que uma parada no meio deixe o banco íntegro (filhos antes dos
 * pais) e para que repetir a ação continue de onde parou. Por isso as contagens
 * parciais voltam junto com a falha, em vez de serem perdidas.
 *
 * Each table goes in batches: one DELETE over a large account ran past the 8 s
 * PostgREST gives a call, and the wipe stopped halfway every time.
 */
export async function apagarDadosOperacionaisDaOrg(
  client: SupabaseClient,
  organizationId: string,
): Promise<ResultadoDoApagamento> {
  const counts = contagensZeradas();
  const ate = Date.now() + PRAZO_DA_LIMPEZA_MS;

  // Before anything is deleted: a replay must not recreate what is about to go.
  for (const [tabela, limpar] of [
    ["webhook_events_log", fecharAvisosDeLoja],
    ["importacoes_de_historico", tirarTelefoneDosCursores],
  ] as const) {
    const erro = await limpar(client, organizationId);
    if (erro) {
      return { ok: false, falha: { tabela, mensagem: erro }, counts, pdfsRemovidos: 0, pdfsPorRemover: true };
    }
  }

  for (const { tabela } of RAIZES_DO_APAGAMENTO) {
    const erro = await apagarTabela(client, tabela, organizationId, ate, counts);
    if (erro) {
      return { ok: false, falha: { tabela, mensagem: erro }, counts, pdfsRemovidos: 0, pdfsPorRemover: true };
    }
  }

  // After the roots: a reservation the hotel system sends while they are being deleted is cleaned too.
  const erroDasReservas = await limparReservas(client, organizationId);
  if (erroDasReservas) {
    return { ok: false, falha: { tabela: "hotelaria_reservas", mensagem: erroDasReservas }, counts, pdfsRemovidos: 0, pdfsPorRemover: true };
  }

  // D10: os PDFs de proposta (bucket `propostas`, path `<org>/<id>.pdf` —
  // lib/propostas/storage.ts) não têm FK nenhuma que os apague sozinhos; o
  // reset "total" só está completo quando a pasta da organização some junto
  // com as linhas de `crm_proposals` apagadas acima. O contador de numeração
  // (`crm_proposal_counters`) NÃO é tocado por este reset — a organização
  // pode zerar o atendimento e continuar numerando propostas de onde parou.
  // `storage.list()` pagina em 100 por padrão (storage-js) — sem o laço,
  // qualquer organização com mais de 100 propostas ficava com PDFs órfãos
  // no bucket depois do reset. Sempre lista do zero: cada `remove()` já tira
  // do bucket os arquivos que acabaram de ser listados, então a próxima
  // chamada devolve o lote seguinte na mesma posição — não precisa (nem pode
  // confiar em) offset, que uma listagem que muda debaixo do pé tornaria
  // instável.
  let pdfsRemovidos = 0;
  let pdfsPorRemover = false;
  const LOTE = 100;
  for (;;) {
    const { data: arquivos, error: listErr } = await client.storage
      .from("propostas")
      .list(organizationId, { limit: LOTE });
    pdfsPorRemover = Boolean(listErr);
    if (listErr || !arquivos || arquivos.length === 0) break;

    const { error: removeErr } = await client.storage
      .from("propostas")
      .remove(arquivos.map((a) => `${organizationId}/${a.name}`));
    pdfsPorRemover = Boolean(removeErr);
    if (removeErr) break;
    pdfsRemovidos += arquivos.length;

    if (arquivos.length < LOTE) break;
  }

  return { ok: true, counts, pdfsRemovidos, pdfsPorRemover };
}
