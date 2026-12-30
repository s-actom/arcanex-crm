/**
 * Gera os lançamentos dos moldes recorrentes.
 *
 * Roda uma vez por dia. Para cada molde ativo, calcula a competência do mês
 * corrente e insere a linha PENDENTE se ela ainda não existir.
 *
 * ⚠️ A IDEMPOTÊNCIA NÃO É DESTA ROTINA. Ela é do índice único
 * `(organization_id, recurring_entry_id, entry_date)`. O erro `23505` só conta
 * como "já existia" depois de a linha ser encontrada nesta organização; sem
 * ela, a rodada conta falha e avisa na Central.
 *
 * ⚠️ NASCE PENDENTE, NUNCA PAGA. O sistema sabe que a conta vence; ele não sabe
 * se alguém pagou. Marcar como paga automaticamente encheria o caixa de dinheiro
 * que não saiu, e o saldo do relatório passaria a mentir todo dia 5.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import type { Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** O teto de linhas por resposta do PostgREST (`max_rows` em `supabase/config.toml`). */
const PAGINA = 1000;
// ponytail: 50 páginas = 50 mil moldes ativos; acima disso os que ficam fora da
// leitura não geram no mês. Um agregado em SQL (RPC, com migration) é o passo
// seguinte, quando alguma instalação chegar lá.
const PAGINAS_MAX = 50;

type MoldeRecorrente = {
  id: string;
  organization_id: string;
  account_id: string;
  account_plan_id: string | null;
  direction: string;
  amount_cents: number;
  currency: string;
  name: string;
  day_of_month: number;
  ends_on: string | null;
};

/**
 * A data da competência deste mês para um molde.
 *
 * ⚠️ ONZE MESES DO ANO NÃO TÊM TODOS OS DIAS. Um molde de dia 31 em fevereiro
 * não pode ser pulado (deixaria de cobrar o aluguel) nem empurrado para março
 * (mudaria a competência): ele cai no último dia do mês.
 *
 * Pura e exportada porque é a regra inteira, e esperar fevereiro para testá-la
 * seria absurdo.
 */
export function competenciaDoMes(ano: number, mes: number, diaDoMes: number): string {
  // Dia 0 do mês seguinte é o último dia deste. `Date.UTC` porque a competência
  // é uma data civil, não um instante: usar o fuso local do servidor faria a
  // mesma instalação gerar dias diferentes conforme onde ela roda.
  const ultimoDia = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  const dia = Math.min(diaDoMes, ultimoDia);
  return `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

/**
 * A competência ainda cabe no contrato? `ends_on` nulo = sem prazo (todo molde
 * digitado à mão); com data, a competência posterior a ela não nasce. Datas
 * ISO `YYYY-MM-DD` comparam como texto.
 */
export function dentroDoPrazo(competencia: string, endsOn: string | null | undefined): boolean {
  return !endsOn || competencia <= endsOn;
}

/** One notice per template and month: the daily run retries, so it must not pile up. */
async function avisarContaNaoLancada(
  admin: ReturnType<typeof createAdminClient>,
  molde: MoldeRecorrente,
  competencia: string,
  idiomas: Map<string, Idioma>,
  requestId: string,
): Promise<"already_there" | "written" | "failed"> {
  // An unread answer is not "no notice": a second one is better than none.
  const { data: aberto, error: erroDaLeitura } = await admin
    .from("agent_inbox_items")
    .select("id")
    .eq("organization_id", molde.organization_id)
    .eq("kind", "other")
    .eq("ref_kind", "money_repair")
    .eq("ref_id", molde.id)
    .gte("created_at", `${competencia.slice(0, 7)}-01`)
    .limit(1)
    .maybeSingle();
  if (aberto) return "already_there";
  if (erroDaLeitura) {
    logger.error("[recurring-entries] leitura do aviso falhou", {
      recurring_entry_id: molde.id,
      organization_id: molde.organization_id,
      error: erroDaLeitura.message,
      requestId,
    });
  }
  const idioma = await idiomaDoAviso(admin, molde.organization_id, idiomas);
  const { error } = await admin.from("agent_inbox_items").insert({
    organization_id: molde.organization_id,
    kind: "other",
    severity: "warn",
    title: traduzir("Uma conta recorrente não foi lançada este mês", idioma),
    body: preencher(
      traduzir("O lançamento de «{conta}» de {mes} não foi criado. O sistema tenta de novo todos os dias até o fim do mês. Depois disso, confira em Faturamento e, se ainda faltar, lance-o à mão.", idioma),
      { conta: molde.name, mes: `${competencia.slice(5, 7)}/${competencia.slice(0, 4)}` },
    ),
    ref_kind: "money_repair",
    ref_id: molde.id,
  });
  if (error) {
    logger.error("[recurring-entries] aviso na Central falhou", {
      recurring_entry_id: molde.id,
      organization_id: molde.organization_id,
      error: error.message,
      requestId,
    });
  }
  return error ? "failed" : "written";
}

/** The entry exists: the notice of an earlier try of this month no longer holds. The next run tries again. Answers how many it closed. */
async function fecharAvisoDoMes(
  admin: ReturnType<typeof createAdminClient>,
  molde: MoldeRecorrente,
  competencia: string,
  requestId: string,
): Promise<number> {
  const { data, error } = await admin
    .from("agent_inbox_items")
    .update({ status: "resolved", resolved_at: new Date().toISOString() })
    .eq("organization_id", molde.organization_id)
    .eq("ref_kind", "money_repair")
    .eq("ref_id", molde.id)
    .eq("status", "open")
    .gte("created_at", `${competencia.slice(0, 7)}-01`)
    .select("id");
  if (error) {
    logger.error("[recurring-entries] aviso resolvido não foi fechado", {
      recurring_entry_id: molde.id,
      organization_id: molde.organization_id,
      error: error.message,
      requestId,
    });
  }
  return data?.length ?? 0;
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const agora = new Date();
  const ano = agora.getUTCFullYear();
  const mes = agora.getUTCMonth() + 1;

  // ⚠️ UMA PÁGINA NÃO É A TABELA. O PostgREST devolve no máximo `max_rows`
  // linhas por resposta (1.000 nesta instalação), então uma leitura só, sem
  // `.range()`, deixava o molde devido de fora quando havia mais de 1.000
  // ativos — e a rota respondia 200 com `gerados: 0` como se não houvesse nada
  // a gerar. O laço é o mesmo desenho de `app/api/v1/ai/jev/route.ts`.
  const moldes: MoldeRecorrente[] = [];
  for (let pagina = 0; pagina < PAGINAS_MAX; pagina++) {
    const { data, error } = await admin
      .from("recurring_entries")
      .select(
        "id, organization_id, account_id, account_plan_id, direction, amount_cents, currency, name, day_of_month, ends_on",
      )
      .eq("is_active", true)
      // Por `id`, a chave primária: ordem total e barata. Ela NÃO isola a
      // leitura de quem muda no meio — o `id` é aleatório (`gen_random_uuid`),
      // então um molde que nasce ou é desativado entre duas páginas desloca as
      // seguintes em uma linha. Repetida, o índice único devolve `23505` ("já
      // existia"); pulada, a competência que já chegou nasce na rodada
      // seguinte, se ainda for o mesmo mês.
      .order("id", { ascending: true })
      .range(pagina * PAGINA, (pagina + 1) * PAGINA - 1);

    if (error) {
      logger.error("[recurring-entries] consulta falhou", { error: error.message, requestId });
      return fail("internal_error", "Falha ao buscar recorrências.", 500, { requestId });
    }

    moldes.push(...((data ?? []) as MoldeRecorrente[]));
    if ((data ?? []).length < PAGINA) break;
  }

  let gerados = 0;
  let jaExistiam = 0;
  let falharam = 0;
  let semAviso = 0;
  let avisosGravados = 0;
  let avisosFechados = 0;
  const idiomas = new Map<string, Idioma>();

  for (const molde of moldes) {
    const competencia = competenciaDoMes(ano, mes, molde.day_of_month);

    // Só gera quando a data já chegou. Sem isto, no dia 1 nasceriam as doze
    // contas do mês inteiro e a tela de pendências viraria uma lista de coisas
    // que ainda não venceram.
    if (competencia > agora.toISOString().slice(0, 10)) continue;
    // O contrato acabou (`ends_on`, gravado pelo ganho do negócio a partir de
    // `recurring_months`): a competência depois do último mês não nasce.
    if (!dentroDoPrazo(competencia, molde.ends_on as string | null)) continue;

    const { error: erroInsert } = await admin.from("financial_entries").insert({
      organization_id: molde.organization_id,
      account_id: molde.account_id,
      account_plan_id: molde.account_plan_id,
      direction: molde.direction,
      amount_cents: molde.amount_cents,
      currency: molde.currency,
      description: molde.name,
      entry_date: competencia,
      status: "pending",
      origin: "recurring",
      recurring_entry_id: molde.id,
    });

    if (!erroInsert) {
      gerados += 1;
      avisosFechados += await fecharAvisoDoMes(admin, molde, competencia, requestId);
      continue;
    }
    // 23505 = o índice único pegou. É o desfecho esperado em toda rodada depois
    // da primeira do mês, desde que o lançamento seja mesmo desta organização.
    if (erroInsert.code === "23505") {
      const { data: existente, error: erroDaConferencia } = await admin
        .from("financial_entries")
        .select("id")
        .eq("organization_id", molde.organization_id)
        .eq("recurring_entry_id", molde.id)
        .eq("entry_date", competencia)
        .limit(1)
        .maybeSingle();
      if (existente) {
        jaExistiam += 1;
        avisosFechados += await fecharAvisoDoMes(admin, molde, competencia, requestId);
        continue;
      }
      if (erroDaConferencia) {
        logger.error("[recurring-entries] conferência do lançamento falhou", {
          recurring_entry_id: molde.id,
          organization_id: molde.organization_id,
          error: erroDaConferencia.message,
          requestId,
        });
      }
    }
    falharam += 1;
    const aviso = await avisarContaNaoLancada(admin, molde, competencia, idiomas, requestId);
    if (aviso === "failed") semAviso += 1;
    if (aviso === "written") avisosGravados += 1;
    logger.error("[recurring-entries] insert falhou", {
      recurring_entry_id: molde.id,
      organization_id: molde.organization_id,
      error: erroInsert.message,
      requestId,
    });
  }

  // Rodada que não gerou nada NÃO é mutação, e não audita — a lei está no
  // CLAUDE.md §Audit log, e `tests/unit/cron-audita-so-quando-ha-efeito.test.ts`
  // varre o AST de toda rota deste diretório atrás de `audit` incondicional.
  if (gerados > 0 || avisosGravados > 0 || avisosFechados > 0) {
    await audit({
      action: "financeiro.recorrencia_gerada",
      resourceType: "financial_entry",
      requestId,
      metadata: { gerados, ja_existiam: jaExistiam, falharam, avisos_gravados: avisosGravados, avisos_fechados: avisosFechados },
    });
  }

  // Nobody was told about an entry that was not created: the scheduler has to see this run as failed.
  if (semAviso > 0) {
    return fail("internal_error", "Há contas recorrentes por lançar sem aviso gravado.", 500, { requestId });
  }

  return ok(
    { moldes: moldes.length, gerados, ja_existiam: jaExistiam, falharam },
    { requestId },
  );
}

export const GET = handle;
export const POST = handle;
