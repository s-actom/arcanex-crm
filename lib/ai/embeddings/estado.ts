/**
 * O estado da chave da base de conhecimento, como a tela o recebe.
 *
 * Um só construtor para a página (render de servidor) e para
 * `GET /api/v1/ai/knowledge/chave` (o polling do hook): eram dois blocos iguais,
 * e um campo novo em só um deles faria a tela mudar de resposta no primeiro
 * refetch.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ehOpenRouterOficial } from "@/lib/agent-engine/edge/llm/providers";
import {
  AVISO_BASE_POR_CONFIRMAR,
  AVISO_SERVICO_COMPATIVEL_SEM_CHAVE,
  baseEsperaConfirmacao,
  BindingDeEmbeddingIlegivelError,
  EXPLICACAO_DA_ORIGEM,
  FamiliaDaBaseIlegivelError,
  familiaDaBase,
  pontoEscolheuServicoCompativel,
  provedorDaBase,
  resolverChaveDeEmbedding,
  type ChaveDeEmbedding,
  type ProvedorDaBase,
} from "@/lib/ai/embeddings/chave";

export type DestinoDoMaterial = ChaveDeEmbedding["provedor"] | "endereco_proprio";

export interface EstadoDaChave {
  pode_indexar: boolean;
  origem: string | null;
  explicacao: string | null;
  chave_em_uso: string | null;
  avisos: string[];
  /** Quem prepara a base: a família gravada ou indexada; sem ela, a da chave. `null` sem nenhuma. */
  provedor: ProvedorDaBase | null;
  /**
   * A base tem família e a chave dela sumiu (removida, desativada, inválida).
   * Outra família com chave NÃO assume sozinha — a tela diz isto e oferece a
   * troca explícita, que refaz a base.
   */
  familia_sem_chave: ProvedorDaBase | null;
  /**
   * O painel escolheu o serviço compatível com OpenAI e a chave dele não serve.
   * A tela diz isso e NÃO oferece outro provedor: a pessoa escolheu não usá-lo.
   */
  servico_compativel_sem_chave: boolean;
  /**
   * O Google só foi lido do índice e o ponto do material tem destino próprio:
   * quem pode preparar a base agora, para a pessoa escolher. Vazio = nada a confirmar.
   * `via` é o destino da chave RESOLVIDA, a mesma que o indexador usa: a tela
   * pede uma autorização e tem de dizer para onde o material vai mesmo.
   */
  base_por_confirmar: Array<{ provedor: ProvedorDaBase; via: DestinoDoMaterial }>;
  /** Para onde dá para trocar AGORA (há chave utilizável do outro lado); `null` = nenhum. */
  pode_trocar_para: ProvedorDaBase | null;
  credenciais_embedding: Array<{
    id: string;
    provider: "openai" | "openrouter" | "google";
    label: string;
    api_key_last4: string | null;
    validated_at: string | null;
    validation_error: string | null;
    is_active: boolean;
  }>;
}

export const AVISO_DA_FAMILIA_ILEGIVEL =
  "Não consegui confirmar agora com que provedor a base é preparada. Recarregue em instantes.";

export const AVISO_DA_ESCOLHA_ILEGIVEL =
  "Não consegui confirmar agora qual chave o painel de Provedores escolheu para o material. Recarregue em instantes.";

/** A instalação também pode trocar o endereço da OpenRouter (`OPENROUTER_BASE_URL`). */
function destinoReal(c: ChaveDeEmbedding): DestinoDoMaterial {
  const trocado = c.provedor === "openrouter" && !ehOpenRouterOficial(c.baseUrl ?? undefined);
  return c.enderecoDaOrganizacao || trocado ? "endereco_proprio" : c.provedor;
}

export async function montarEstadoDaChave(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<EstadoDaChave> {
  // A tela é INFORMAÇÃO: se a família não pôde ser lida, ela ainda mostra a
  // chave e diz que não sabe o provedor — sem oferecer troca nenhuma.
  let base: Awaited<ReturnType<typeof familiaDaBase>> = null;
  let familiaIlegivel = false;
  try {
    base = await familiaDaBase(organizationId);
  } catch (err) {
    if (!(err instanceof FamiliaDaBaseIlegivelError)) throw err;
    familiaIlegivel = true;
  }
  const familia = base?.familia ?? null;
  const inferida = base?.origem === "indice";
  // Sem a escolha do painel, a tela não afirma chave nenhuma — nem que ela
  // sumiu, nem para onde trocar.
  let escolhaIlegivel = false;
  const chaveDa = async (f: ProvedorDaBase | null, escolhida = false) => {
    try {
      return await resolverChaveDeEmbedding(organizationId, "embedding_indexar", {
        familia: f,
        inferida: !escolhida && inferida && f === familia,
      });
    } catch (err) {
      if (!(err instanceof BindingDeEmbeddingIlegivelError)) throw err;
      escolhaIlegivel = true;
      return null;
    }
  };
  const [chave, { data }] = await Promise.all([
    chaveDa(familia),
    supabase
      .from("ai_provider_credentials_safe")
      .select("id, provider, label, api_key_last4, validated_at, validation_error, is_active")
      .eq("organization_id", organizationId)
      .in("provider", ["openai", "openrouter", "google"])
      .order("created_at", { ascending: true }),
  ]);
  const credenciais = (data ?? []) as EstadoDaChave["credenciais_embedding"];
  const provedor = familiaIlegivel ? null : (familia ?? (chave ? provedorDaBase(chave) : null));

  // A troca só é oferecida quando a OUTRA família tem chave utilizável agora.
  const outra: ProvedorDaBase | null =
    provedor === "openai" ? "google" : provedor === "google" ? "openai" : null;
  let servicoCompativelSemChave = false;
  const porConfirmar: EstadoDaChave["base_por_confirmar"] = [];
  let pontoParado: Awaited<ReturnType<typeof baseEsperaConfirmacao>> = null;
  if (!escolhaIlegivel) {
    try {
      pontoParado = await baseEsperaConfirmacao(organizationId, base);
      if (pontoParado) {
        for (const provedor of ["google", "openai"] as const) {
          const c = await chaveDa(provedor, true);
          if (c) porConfirmar.push({ provedor, via: destinoReal(c) });
        }
      }
    } catch (err) {
      if (!(err instanceof BindingDeEmbeddingIlegivelError)) throw err;
      escolhaIlegivel = true;
    }
  }
  if (chave === null && !escolhaIlegivel && porConfirmar.length === 0) {
    try {
      servicoCompativelSemChave = await pontoEscolheuServicoCompativel(
        organizationId,
        "embedding_indexar",
        familia,
        inferida,
      );
    } catch (err) {
      if (!(err instanceof BindingDeEmbeddingIlegivelError)) throw err;
      escolhaIlegivel = true;
    }
  }
  const podeTrocarPara =
    outra && !escolhaIlegivel && !servicoCompativelSemChave && porConfirmar.length === 0 && (await chaveDa(outra))
      ? outra
      : null;

  return {
    pode_indexar: chave !== null,
    origem: chave?.origem ?? null,
    explicacao: chave ? EXPLICACAO_DA_ORIGEM[chave.origem] : null,
    chave_em_uso: chave?.rotulo ?? null,
    avisos: [
      ...(chave?.avisos ?? []),
      ...(familiaIlegivel ? [AVISO_DA_FAMILIA_ILEGIVEL] : []),
      ...(escolhaIlegivel ? [AVISO_DA_ESCOLHA_ILEGIVEL] : []),
      ...(servicoCompativelSemChave ? [AVISO_SERVICO_COMPATIVEL_SEM_CHAVE] : []),
      ...(pontoParado && porConfirmar.length > 0 ? [AVISO_BASE_POR_CONFIRMAR[pontoParado]] : []),
    ],
    provedor,
    familia_sem_chave:
      familia !== null &&
      chave === null &&
      !escolhaIlegivel &&
      !servicoCompativelSemChave &&
      porConfirmar.length === 0
        ? familia
        : null,
    servico_compativel_sem_chave: servicoCompativelSemChave,
    base_por_confirmar: porConfirmar,
    pode_trocar_para: podeTrocarPara,
    credenciais_embedding: credenciais,
  };
}
