import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET /api/v1/external-db/connections/:id/recipes (qualquer autenticado)
 * PUT /api/v1/external-db/connections/:id/recipes (admin)
 *
 * As INSTÂNCIAS DE RECEITA da conexão: receita escolhida + parâmetros preenchidos
 * na tela (fixos), gravados na coluna `receitas` (jsonb) de
 * `external_db_connections`. O GET lê com `organization_id` SÓ da sessão e o `id`
 * da conexão (zero linhas → 404). Bruto inválido → lista vazia, nunca 500 mudo.
 *
 * NÃO exige que a receita rode agora: a pré-visualização é que consulta o banco de
 * origem, e só para `mysql` nesta fatia. Se alguma instância só aceita um motor que
 * não é o desta conexão, recusa com `receita_incompatível_com_o_motor` (422).
 *
 * A organização vem do contexto autenticado, nunca do corpo.
 *
 * O audit guarda contagens (instâncias, ativas, públicas) e as receitas cuja marca
 * de pública mudou (id, receita e rótulo) — nunca os parâmetros de fixos (podem
 * conter dado do cliente).
 */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { atualizarReceitasSchema, ErroDeFixosInvalidos, validarFixosDaReceita, lerReceitasDoBanco } from "@/lib/external-db/receitas/instancias";
import { primeiroDestinoInvalido } from "@/lib/external-db/receitas/destino-no-banco";
import { receitaDe } from "@/lib/external-db/receitas/registro";
import { AVISO_DE_VERSAO_ANTIGA, CODIGO_DE_VERSAO_ANTIGA } from "@/lib/external-db/versao-da-ligacao";
import { mudancasDeMarca, receitasMarcadas } from "@/lib/external-db/marcas-publicas";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { traduzir } from "@/lib/i18n/dicionario";
import { createAdminClient } from "@/lib/supabase/admin";

import { seModuloDesligado } from "../../../_falha";

export const dynamic = "force-dynamic";

const versaoSchema = z.iso.datetime({ offset: true });

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const desligado = await seModuloDesligado(requestId);
  if (desligado) return desligado;
  const { id } = await ctx.params;

  const authz = await requireRole("viewer", { requestId, resource: "external_db_connections" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const { data, error } = await createAdminClient()
    .from("external_db_connections")
    .select("receitas, updated_at")
    .eq("organization_id", authz.org.orgId)
    .eq("id", id)
    .maybeSingle();

  if (error) return fail("internal_error", "Erro ao ler as receitas.", 500, { requestId });
  if (!data) return fail("not_found", t("Conexão não encontrada."), 404, { requestId });

  // Bruto inválido → lista vazia: o que o assistente enxerga é nada, falha fechada.
  const lida = lerReceitasDoBanco(data.receitas);
  return ok(
    { receitas: lida.ok ? lida.instancias : [], updated_at: data.updated_at as string },
    { requestId },
  );
}

export async function PUT(req: NextRequest, ctx: Ctx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const desligado = await seModuloDesligado(requestId);
  if (desligado) return desligado;
  const { id } = await ctx.params;

  const authz = await requireRole("admin", { requestId, resource: "external_db_connections" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user: authUser, org: activeOrg } = authz;

  const limite = await checkRateLimit(`external-db:write:${activeOrg.orgId}`, 30, 60);
  if (!limite.allowed) {
    return fail("rate_limited", t("Muitas alterações em pouco tempo. Tente de novo em instantes."), 429, {
      requestId,
    });
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }

  const { updated_at, ...corpo } = (rawBody ?? {}) as Record<string, unknown>;
  const versao = versaoSchema.safeParse(updated_at);
  if (!versao.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, {
      requestId,
      details: { fieldErrors: { updated_at: ["required"] } },
    });
  }
  const parsed = atualizarReceitasSchema.safeParse(corpo);
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) {
      const strings = issue.path.filter((p) => typeof p === "string");
      const chave = strings.length > 0 ? strings[strings.length - 1]! : "receitas";
      (fieldErrors[chave] ??= []).push(issue.message);
    }
    return fail("validation_failed", t("Campos inválidos."), 422, {
      requestId,
      details: { fieldErrors },
    });
  }
  const { receitas } = parsed.data;

  // Fixos inválidos são erro de entrada: 422 antes de qualquer leitura do banco.
  for (const inst of receitas) {
    try {
      validarFixosDaReceita(inst.receita, inst.fixos);
    } catch (err) {
      // Os motivos por CAMPO (o Zod da receita escreve em português) vão no
      // 422: a tela mostra a frase que explica o que falta, em vez de um
      // "Campos inválidos." genérico.
      const fieldErrors =
        err instanceof ErroDeFixosInvalidos ? err.fieldErrors : undefined;
      return fail(
        "validation_failed",
        t("Os parâmetros fixos da receita são inválidos."),
        422,
        {
          requestId,
          details: fieldErrors
            ? { fieldErrors }
            : err instanceof Error
              ? err.message
              : String(err),
        },
      );
    }
  }

  // Carrega a conexão para conferir o motor (db_type) antes de gravar.
  const admin = createAdminClient();
  const { data: conexao, error: erroConexao } = await admin
    .from("external_db_connections")
    .select("db_type, receitas")
    .eq("organization_id", activeOrg.orgId)
    .eq("id", id)
    .maybeSingle();

  if (erroConexao) return fail("internal_error", "Erro ao ler a conexão.", 500, { requestId });
  if (!conexao) return fail("not_found", t("Conexão não encontrada."), 404, { requestId });

  // R5b: o funil e a etapa de destino do interesse têm de existir NESTA organização,
  // estar ativos e a etapa ser do funil. A organização vem da sessão, nunca do corpo.
  const destinoRuim = await primeiroDestinoInvalido(admin, activeOrg.orgId, receitas);
  if (destinoRuim !== null) {
    return fail(
      "validation_failed",
      t("O funil ou a etapa escolhidos para o interesse do cliente não existem ou não estão ativos."),
      422,
      { requestId, details: { fieldErrors: { destino_do_interesse: [t("Escolha um funil e uma etapa ativos.")] } } },
    );
  }

  // Se alguma receita só aceita mysql, a conexão deve ser mysql.
  let receitasIncompativeis = false;
  for (const inst of receitas) {
    const receita = receitaDe(inst.receita);
    if (receita && !receita.motores.includes(conexao.db_type as "mysql" | "postgres")) {
      receitasIncompativeis = true;
    }
  }
  if (receitasIncompativeis) {
    return fail(
      "receita_incompativel_com_o_motor",
      t("Esta conexão não aceita alguma das receitas escolhidas (o banco é do motor errado)."),
      422,
      { requestId },
    );
  }

  // The public mark was given to one origin of data: if `receita` or `fixos`
  // change, this write turns it off, whatever the request says.
  const antes = lerReceitasDoBanco(conexao.receitas);
  const anteriores = new Map((antes.ok ? antes.instancias : []).map((i) => [i.id, i]));
  const aGravar = receitas.map((inst) => {
    const anterior = anteriores.get(inst.id);
    if (!anterior) return inst;
    const mudou = anterior.receita !== inst.receita || !isDeepStrictEqual(anterior.fixos, inst.fixos);
    return { ...inst, publica: mudou ? false : (inst.publica ?? anterior.publica) };
  });

  const { data: atualizado, error } = await admin
    .from("external_db_connections")
    .update({ receitas: aGravar })
    .eq("organization_id", activeOrg.orgId)
    .eq("id", id)
    .eq("updated_at", versao.data)
    .select("receitas, updated_at")
    .maybeSingle();

  if (error) return fail("internal_error", "Erro ao salvar as receitas.", 500, { requestId });
  // The row was read just above: no match here means it is another version now.
  if (!atualizado) return fail(CODIGO_DE_VERSAO_ANTIGA, t(AVISO_DE_VERSAO_ANTIGA), 409, { requestId });

  const lida = lerReceitasDoBanco(atualizado.receitas);
  const ativas = lida.ok ? lida.instancias.filter((i) => i.ativa).length : 0;

  const publicas = lida.ok ? lida.instancias.filter((i) => i.publica === true).length : 0;

  await audit({
    action: "external_db_recipes.updated",
    actorUserId: authUser.id,
    organizationId: activeOrg.orgId,
    resourceType: "external_db_connection",
    resourceId: id,
    requestId,
    metadata: {
      receitas: receitas.length,
      ativas,
      publicas,
      ...mudancasDeMarca(
        receitasMarcadas(antes.ok ? antes.instancias : []),
        receitasMarcadas(lida.ok ? lida.instancias : []),
        (r) => r.id,
      ),
    },
  });

  return ok(
    { receitas: lida.ok ? lida.instancias : [], updated_at: atualizado.updated_at as string },
    { requestId },
  );
}
