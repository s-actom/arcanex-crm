import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * Épico Operação Visível (F1) — resolve de uma vez TODOS os avisos abertos da org.
 *
 * POST sem corpo. A Central só resolvia item a item (`[id]/route.ts`), e uma
 * instalação real chegou a 144 abertos: a única saída era clicar 144 vezes.
 *
 * ─── Por que não há Zod aqui, se a doutrina manda validar todo input ───────
 *
 * Porque NÃO HÁ input externo. Não há corpo lido, não há query, não há
 * parâmetro de rota: a organização vem do cookie validado contra as
 * memberships (`requireRole` → `resolveActiveOrg`) e o ator vem do JWT
 * (`getUser`). O único predicado do `update` — a própria org e `status='open'`
 * — é resolvido no servidor. Um `z.object({}).strict()` sobre um corpo que
 * ninguém lê validaria nada e criaria um modo de falha novo. Se um dia esta
 * rota aceitar um recorte (um `kind`, uma faixa de data), ele nasce com Zod.
 *
 * ─── O audit não leva resource_id, e isso é o conserto de um bug ──────────
 *
 * `api_audit_log.resource_id` é `uuid`. Um rótulo como `"bulk"` ali devolve
 * `invalid input syntax for type uuid`, e como o audit é fire-and-forget a
 * mutação segue verde enquanto a trilha some — exatamente o modo de falha que
 * o cabeçalho de `lib/audit/index.ts` documenta, e que
 * `tests/unit/audit-resource-id-e-uuid` reprova. O lote não tem UM recurso: o
 * campo vai nulo e a contagem vai no metadata, o mesmo desenho de
 * `app/api/v1/leads/bulk/route.ts`.
 *
 * Rodada sem efeito (nenhum aviso aberto) não audita: não houve mutação, e
 * auditar o vazio é a mesma poluição que a doutrina já barrou nos crons.
 */
import { randomUUID } from "node:crypto";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
<<<<<<< HEAD
import {
  avisoVisivelPara,
  PAPEL_MINIMO_DA_CENTRAL,
  SEM_AVISOS_DE_ADMINISTRACAO,
  veAvisosDeAdministracao,
} from "@/lib/ai/inbox-destino";
import { isRestricted } from "@/lib/contacts/session-sees";
=======
import { lerAvisosEmJanelas } from "@/lib/ai/avisos-em-janelas";
import { avisoVisivelPara, PAPEL_MINIMO_DA_CENTRAL } from "@/lib/ai/inbox-destino";
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
import { requireRole } from "@/lib/auth/require-role";
import { escreveComoPlatformAdmin } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { REF_DA_DUVIDA_DE_SAIDA } from "@/lib/opt-out/revisao";
import { createAdminClient } from "@/lib/supabase/admin";
<<<<<<< HEAD
=======
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Até 5.100 avisos examinados por clique, do mais recente para o mais antigo. */
const JANELAS_DO_LOTE = 17;

export async function POST(): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();

  // Mesmo piso do aviso avulso (`agent` — spec 13 §4, viewer é read-only). O
  // lote é mais largo, mas não é mais destrutivo: resolver não apaga nada,
  // reabrir continua permitido, e a linha resolvida segue visível na aba
  // "Resolvidos". Subir para `manager` exigiria gatear o botão em `manager`
  // também — senão a tela oferece ao atendente o que a rota recusa.
  const authz = await requireRole(PAPEL_MINIMO_DA_CENTRAL, { requestId, resource: "agent_inbox_items" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user: authUser, org } = authz;

  // Só o que ESTA pessoa vê: a sessão lê os abertos (a policy segue o destinatário e o
  // que o aviso aponta), e o servidor grava exatamente esses.
  const sessao = await createClient();
  const admin = createAdminClient();
  const abertos = await lerAvisosEmJanelas<{ id: string }>(
    { sessao, admin },
    { orgId: org.orgId, userId: authUser.id, status: "open" },
    { colunas: "id", janelas: JANELAS_DO_LOTE },
  );
  if (abertos.erro) {
    return fail("internal_error", t("Falha ao resolver os avisos."), 500, { requestId });
  }

  // Service role bypassa RLS: o filtro por organização é EXPLÍCITO e vem da org
  // ativa resolvida do cookie, nunca do corpo. Sem ele o update alcançaria os
  // avisos de todos os tenants da instalação.
<<<<<<< HEAD
  const admin = createAdminClient();
  // Closing is a write: read-only platform support sees these notices and changes none.
  const podeFechar = veAvisosDeAdministracao(org.role, escreveComoPlatformAdmin(authUser));
  const fechar = (ids?: string[]) => {
    let alteracao = admin
      .from("agent_inbox_items")
      .update({ status: "resolved" })
      .eq("organization_id", org.orgId)
      // Só o que ESTA pessoa vê: o aviso pessoal do colega (0689) não é dela para resolver.
      .or(avisoVisivelPara(authUser.id))
      // A possible opt-out holds every automated send until someone reads that conversation:
      // it is decided one by one, never in bulk, whatever the role.
      .or(`ref_kind.is.null,ref_kind.neq.${REF_DA_DUVIDA_DE_SAIDA}`)
      .eq("status", "open");
    if (!podeFechar) alteracao = alteracao.or(SEM_AVISOS_DE_ADMINISTRACAO);
    if (ids) alteracao = alteracao.in("id", ids);
    return alteracao.select("id");
  };

  let count = 0;
  let falhou = false;
  if (!(await isRestricted({ organizationId: org.orgId, role: org.role }))) {
    const { data, error } = await fechar();
    falhou = Boolean(error);
    count = data?.length ?? 0;
  } else {
    // A restricted seller closes only what the session reads, a batch at a time (short URL, no cap).
    // A failed read closes nothing more.
    const sessao = await createClient();
    for (;;) {
      let leitura = sessao
        .from("agent_inbox_items")
        .select("id")
        .eq("organization_id", org.orgId)
        .or(avisoVisivelPara(authUser.id))
        .or(`ref_kind.is.null,ref_kind.neq.${REF_DA_DUVIDA_DE_SAIDA}`)
        .eq("status", "open")
        .limit(100);
      if (!podeFechar) leitura = leitura.or(SEM_AVISOS_DE_ADMINISTRACAO);
      const vistos = await leitura;
      falhou = Boolean(vistos.error);
      if (falhou || !vistos.data?.length) break;
      const { data, error } = await fechar(vistos.data.map((v) => v.id as string));
      falhou = Boolean(error);
      // Nothing changed: stop, or the same batch would come back forever.
      if (falhou || !data?.length) break;
      count += data.length;
    }
  }

=======
  const { data, error } = await buscaEmLotes<{ id: string }>(
    abertos.linhas.map((l) => l.id),
    (lote) =>
      admin
        .from("agent_inbox_items")
        .update({ status: "resolved" })
        .eq("organization_id", org.orgId)
        .or(avisoVisivelPara(authUser.id))
        .eq("status", "open")
        .in("id", lote)
        .select("id"),
  );
  if (error) {
    return fail("internal_error", t("Falha ao resolver os avisos."), 500, { requestId });
  }

  const count = data.length;
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
  if (count > 0) {
    await audit({
      action: "ai.inbox_item_status_changed",
      actorUserId: authUser.id,
      organizationId: org.orgId,
      resourceType: "agent_inbox_items",
      resourceId: null,
      requestId,
      metadata: { status: "resolved", bulk: true, count },
    });
  }

  // After the audit: batches already closed stay on the record.
  if (falhou) return fail("internal_error", t("Falha ao resolver os avisos."), 500, { requestId });

  return ok({ resolved_count: count }, { requestId });
}
