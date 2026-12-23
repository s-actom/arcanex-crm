/**
 * Épico Operação Visível (F1) — central de avisos do agente.
 * GET → agent_inbox_items da org (default: abertos). Abertos: os mais graves
 * primeiro e, entre iguais, os mais recentes; resolvidos/todos: mais recente
 * primeiro (é histórico, não fila).
 * Itens de plataforma (organization_id null) são do operador do sistema, não
 * do tenant — nunca entram aqui.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { hiddenNotices, type NoticeRef } from "@/lib/ai/inbox-escondidos";
import { isRestricted } from "@/lib/contacts/session-sees";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  avisoVisivelPara,
  PAPEL_MINIMO_DA_CENTRAL,
  resolverDestinosDosAvisos,
  SEM_AVISOS_DE_ADMINISTRACAO,
  veAvisosDeAdministracao,
} from "@/lib/ai/inbox-destino";
import { resolverNegocioDosAvisos } from "@/lib/ai/inbox-negocio";
import { anexarLinkDePagamento } from "@/lib/cobranca/central";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

/** Ordem da fila aberta: a camada de cima sai inteira antes da seguinte. */
const GRAVIDADES = ["critical", "warn", "info"] as const;

const querySchema = z.object({
  status: z.enum(["open", "ack", "resolved", "all"]).default("open"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole(PAPEL_MINIMO_DA_CENTRAL, { requestId, resource: "agent_inbox_items" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { org } = authz;
  // Aviso com destinatário (0689) só aparece para ele — na lista E no sino.
  const visivel = avisoVisivelPara(authz.user.id);
  const administra = veAvisosDeAdministracao(org.role, authz.user.is_platform_admin);

  const parsed = querySchema.safeParse(
    Object.fromEntries(new URL(req.url).searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_failed", t("Query inválida."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }
  const { status, limit } = parsed.data;

  const admin = createAdminClient();
  const buscar = (severity?: (typeof GRAVIDADES)[number]) => {
    let query = admin
      .from("agent_inbox_items")
      .select("id, kind, severity, title, body, ref_kind, ref_id, negocios, status, created_at")
      .eq("organization_id", org.orgId)
      .or(visivel)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (status !== "all") query = query.eq("status", status);
    if (severity) query = query.eq("severity", severity);
    if (!administra) query = query.or(SEM_AVISOS_DE_ADMINISTRACAO);
    return query;
  };
  // Ordenar em memória os N mais recentes esconderia um crítico mais antigo
  // que não coube nos N: a fila aberta é buscada POR CAMADA de gravidade.
  // ponytail: até 3×limit linhas lidas para devolver `limit`; consulta
  // sequencial que para quando enche, se um dia pesar.
  const resultados = await Promise.all(
    status === "open" ? GRAVIDADES.map((g) => buscar(g)) : [buscar()],
  );
  if (resultados.some((r) => r.error)) {
    return fail("internal_error", t("Falha ao carregar os avisos."), 500, { requestId });
  }
  const lidos = resultados.flatMap((r) => r.data ?? []).slice(0, limit);
  const caller = { organizationId: org.orgId, role: org.role };
  const restrito = await isRestricted(caller);
  const escondidos = restrito ? await hiddenNotices(caller, lidos as NoticeRef[]) : new Set<string>();
  const data = lidos.filter((i) => !escondidos.has(i.id));

  let contagem = admin
    .from("agent_inbox_items")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", org.orgId)
    .or(visivel)
    .eq("status", "open");
  if (!administra) contagem = contagem.or(SEM_AVISOS_DE_ADMINISTRACAO);
  let { count: openCount } = await contagem;
  if (restrito) {
    // The badge counts what the list would show. ponytail: the first 1000 open notices.
    let abertos = admin
      .from("agent_inbox_items")
      .select("id, ref_kind, ref_id")
      .eq("organization_id", org.orgId)
      .or(visivel)
      .eq("status", "open")
      .limit(1000);
    if (!administra) abertos = abertos.or(SEM_AVISOS_DE_ADMINISTRACAO);
    const { data: linhas } = await abertos;
    const fora = await hiddenNotices(caller, (linhas ?? []) as NoticeRef[]);
    openCount = (linhas ?? []).length - fora.size;
  }

  // Um client autenticado para as duas leituras da sessão: destino e negócio.
  const leitor = await createClient();
  // O idioma é o de QUEM LÊ: o título do aviso de negócio parado é montado aqui,
  // com o nome do negócio resolvido ao vivo (o aviso não guarda nome — #5238).
  const comDestino = await resolverDestinosDosAvisos(leitor, org.orgId, org.role, data, authz.user.idioma);
  // #5351: a tarefa e a conversa do negócio são traduzidas aqui, no lote, para
  // que a tela agrupe avisos E tarefas do mesmo negócio. A lista continua 1:1
  // com `agent_inbox_items` — o sino e o som leem esta mesma resposta.
  const comNegocio = await resolverNegocioDosAvisos(leitor, org.orgId, comDestino);
  const items = await anexarLinkDePagamento(admin, org.orgId, org.role, comNegocio);
  return ok({ items, open_count: openCount ?? 0 }, { requestId });
}
